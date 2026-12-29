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

const route = { query: {} as Record<string, string> }
const replace = vi.fn<(location: unknown) => Promise<void>>().mockResolvedValue()
vi.mock('vue-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('vue-router')>()),
  useRoute: () => route,
  useRouter: () => ({ replace }),
}))

enableAutoUnmount(afterEach)
afterEach(() => {
  route.query = {}
  replace.mockClear()
  vi.useRealTimers()
})

const { t } = i18n.global
const sample: Schemas['TrainingLoadResponse'] = {
  start_date: '2026-12-01',
  end_date: '2026-12-02',
  ftp_watts: 245,
  max_heart_rate_bpm: 190,
  max_heart_rate_estimated: false,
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
  it('associates the load range with its own card and keeps it separate from the power curve', async () => {
    const view = mountTraining(sample)
    await flushPromises()
    expect(
      view.get('header [role=group]').element.closest('header')?.querySelector('h2')?.textContent,
    ).toBe(t('training.load.title'))
  })

  it('previews all four readings, pins a day for the ride list and map, and restores recent rides on Escape', async () => {
    const view = mountTraining({
      ...sample,
      rides: [
        ...sample.rides!,
        { activity_id: '2', date: '2026-12-02', name: 'Reset', load: 0, source: 'heart_rate' },
      ],
    })
    await flushPromises()
    const chart = view.get('[role="slider"]')
    vi.spyOn(chart.element, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 0, 200, 120))
    await chart.trigger('pointermove', { pointerType: 'mouse', clientX: 30 })
    expect(
      view
        .get('dl')
        .findAll('dd')
        .map((value) => value.text()),
    ).toEqual([expect.stringContaining('-9'), '23', '41', '84'])
    expect(view.text()).toContain('Reset')
    await chart.trigger('pointerdown', { pointerType: 'mouse', clientX: 30 })
    await chart.trigger('pointerup', { pointerType: 'mouse', clientX: 30 })
    await chart.trigger('pointerleave', { pointerType: 'mouse' })
    expect(view.text()).not.toContain('Reset')
    expect(view.get('ul').text()).toContain(t('training.load.source.power'))
    expect(view.get('dd').text()).toContain('-9')
    expect(view.findAllComponents(RouterLinkStub).map((link) => link.props('to'))).toContainEqual({
      name: 'heatmap',
      query: { range: 'custom', from: sample.start_date, to: sample.start_date, mode: 'lines' },
    })
    await chart.trigger('keydown', { key: 'End' })
    await chart.trigger('keydown', { key: 'Enter' })
    expect(view.get('ul').text()).toContain(t('training.load.source.heart_rate'))
    expect(view.get('dl').findAll('dd')[3]!.text()).toBe('0')
    expect(view.get('ul').text()).not.toContain(t('training.load.source.power'))
    await chart.trigger('keydown', { key: 'Escape' })
    expect(view.text()).toContain(t('training.load.rides'))
    expect(view.get('dl').findAll('dd')[3]!.text()).toBe('84')
  })

  it('keeps highlighted series when changing range and opens a linked date outside the current window', async () => {
    vi.setSystemTime(new Date(2028, 0, 15))
    route.query = { day: sample.end_date }
    const view = mountTraining()
    await flushPromises()
    expect(apiFetch).toHaveBeenCalledWith(
      `/activities/summaries/training-load?start_date=${windowStart(90, sample.end_date)}&end_date=${sample.end_date}`,
      expect.anything(),
    )
    const metric = () =>
      view.findAll('button').find((b) => b.text() === t('training.load.fatigue'))!
    await metric().trigger('click')
    await view.get('header [role="group"]').findAll('button')[1]!.trigger('click')
    await flushPromises()
    expect(metric().attributes('aria-pressed')).toBe('true')
    expect(replace).toHaveBeenLastCalledWith({
      query: expect.objectContaining({ day: sample.end_date, window: '180' }),
    })
    await view.get('[role="slider"]').trigger('keydown', { key: 'Escape' })
    await flushPromises()
    expect(apiFetch).toHaveBeenCalledWith(
      `/activities/summaries/training-load?start_date=${windowStart(180)}&end_date=${windowStart(1)}`,
      expect.anything(),
    )
  })

  it('only resolves unmeasured rides on a selected day and never turns a missing load into zero', async () => {
    const view = mountTraining({ ...sample, rides_without_load: 1 })
    await flushPromises()
    expect(apiFetch).not.toHaveBeenCalledWith(
      expect.stringContaining('/activities?'),
      expect.anything(),
    )
    vi.mocked(apiFetch).mockResolvedValueOnce({
      items: [{ id: '3', name: 'Missing HR' }],
      next: null,
    })
    const chart = view.get('[role="slider"]')
    await chart.trigger('keydown', { key: 'End' })
    await chart.trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(apiFetch).toHaveBeenCalledWith(
      expect.stringContaining(
        '/activities?start_date=2026-12-02&end_date=2026-12-02&is_hidden=false',
      ),
      expect.anything(),
    )
    expect(view.text()).toContain('Missing HR')
    expect(view.get('dl').findAll('dd')[3]!.text()).toBe('—')
    expect(chart.attributes('aria-valuetext')).toContain('—')
  })

  it('ignores invalid dates and commits a touch drag only on release, including confirmed rest days', async () => {
    vi.setSystemTime(new Date(2026, 11, 2))
    route.query = { day: '2025-02-29', window: '365' }
    const view = mountTraining({ ...sample, rides_without_load: 1 })
    await flushPromises()
    expect(replace).toHaveBeenLastCalledWith({ query: { window: '365' } })
    const chart = view.get('[role="slider"]')
    vi.spyOn(chart.element, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 0, 200, 120))
    await chart.trigger('pointerdown', { pointerType: 'touch', clientX: 30 })
    await chart.trigger('pointermove', { pointerType: 'touch', clientX: 180 })
    expect(view.get('dl').findAll('dd')[3]!.text()).toBe('—')
    await chart.trigger('pointercancel', { pointerType: 'touch' })
    expect(view.get('dl').findAll('dd')[3]!.text()).toBe('84')
    expect(apiFetch).not.toHaveBeenCalledWith(
      expect.stringContaining('/activities?'),
      expect.anything(),
    )
    vi.mocked(apiFetch).mockResolvedValueOnce({ items: [], next: null })
    await chart.trigger('pointerdown', { pointerType: 'touch', clientX: 30 })
    await chart.trigger('pointerup', { pointerType: 'touch', clientX: 180 })
    await flushPromises()
    expect(view.get('dl').findAll('dd')[3]!.text()).toBe('0')
    expect(view.text()).toContain(t('training.load.noRides'))
    await view.get(`[aria-label="${t('training.load.reset')}"]`).trigger('click')
    expect(view.text()).toContain(t('training.load.rides'))
  })

  it.each([false, true])(
    'can reset an older pinned day with no chart (failed request %s)',
    async (failed) => {
      vi.setSystemTime(new Date(2026, 11, 2))
      route.query = { day: '2025-01-01', window: '180' }
      const view = mountTraining({ ...sample, days: [], rides: [] }, failed)
      await flushPromises()
      await view.get(`[aria-label="${t('training.load.reset')}"]`).trigger('click')
      await flushPromises()
      expect(replace).toHaveBeenLastCalledWith({ query: { window: '180' } })
      expect(apiFetch).toHaveBeenCalledWith(
        `/activities/summaries/training-load?start_date=${windowStart(180)}&end_date=${windowStart(1)}`,
        expect.anything(),
      )
    },
  )

  it('keeps a highlighted series through a range with no load data', async () => {
    const view = mountTraining()
    await flushPromises()
    const metric = () => view.findAll('button').find((b) => b.text() === t('training.load.form'))!
    await metric().trigger('click')
    vi.mocked(apiFetch).mockResolvedValueOnce({ ...sample, days: [], rides: [] })
    const ranges = view.get('header [role="group"]').findAll('button')
    await ranges[1]!.trigger('click')
    await flushPromises()
    expect(view.find('[role="slider"]').exists()).toBe(false)
    await ranges[0]!.trigger('click')
    await flushPromises()
    expect(metric().attributes('aria-pressed')).toBe('true')
  })

  it('opens a linked ride when the rider’s local day is ahead of the viewer', async () => {
    vi.setSystemTime(new Date(2026, 11, 1, 22))
    route.query = { day: sample.end_date }
    const view = mountTraining()
    await flushPromises()
    expect(apiFetch).toHaveBeenCalledWith(
      `/activities/summaries/training-load?start_date=${windowStart(90, sample.end_date)}&end_date=${sample.end_date}`,
      expect.anything(),
    )
    expect(view.get('time').attributes('datetime')).toBe(sample.end_date)
    expect(view.text()).toContain(t('training.load.noRides'))
  })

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

  it('identifies an age-derived maximum in the calculation details', async () => {
    const view = mountTraining({ ...sample, max_heart_rate_estimated: true })
    await flushPromises()
    expect(view.get('details').text()).toContain(
      t('training.load.maxHrEstimated', { bpm: '190 bpm' }),
    )
    expect(view.text()).not.toContain(t('training.load.missingMaxHr'))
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
      `/activities/summaries/training-load?start_date=${windowStart(180)}&end_date=${windowStart(1)}`,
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

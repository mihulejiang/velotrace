import { mount } from '@vue/test-utils'
import { expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import FilmTimeline from '@/features/film/components/FilmTimeline.vue'
import type { FilmEvent } from '@/features/film/utils/filmEvents'
import { buildFilmScript } from '@/features/film/utils/filmScript'
import i18n from '@/i18n'

function mountTimeline(durationS: 15 | 30 | 60) {
  const script = buildFilmScript(
    [0, 1, 2].map((index) => ({
      index,
      lat: 31,
      lng: 121 + index,
      distanceM: 1000 * index,
      elevationM: null,
      timeS: index * 100,
      hr: null,
      gradePct: null,
      power: null,
      cadence: null,
      bearing: 0,
      speedKmh: 36,
    })),
    [],
    { durationS, fps: 30 },
  )
  script.cards.push({ id: 'peak', kind: 'maxSpeed', t0: 8, t1: 10 })
  return mount(FilmTimeline, {
    global: { plugins: [i18n] },
    props: {
      script,
      currentT: 0,
      selectedId: null,
      shifts: {},
      beats: [],
      events: new Map<string, FilmEvent>([
        ['peak', { kind: 'maxSpeed', distanceM: 500, id: 'peak', value: 54 }],
      ]),
    },
  })
}

it('zooms and keyboard-seeks to the visible part of a highlight', async () => {
  const view = mountTimeline(30)
  await view.get('button[aria-label="Zoom in"]').trigger('click')
  expect(view.text()).toContain('2×')
  await view.get('button[title="Drag to move the card earlier or later."]').trigger('click')
  expect(view.emitted('seek')).toEqual([[9]])
  expect(view.emitted('select')).toEqual([['peak']])
})

it('keeps a card drag bound to its own pointer and stops on capture loss or export', async () => {
  const view = mountTimeline(30)
  const card = view.get('button.cursor-grab').element as HTMLButtonElement
  card.setPointerCapture = vi.fn<(id: number) => void>()
  Object.defineProperty(view.get('.select-none').element, 'clientWidth', { value: 300 })
  function send(type: string, id: number, x: number) {
    const event = new MouseEvent(type, { bubbles: true, clientX: x })
    Object.defineProperty(event, 'pointerId', { value: id })
    card.dispatchEvent(event)
  }
  send('pointerdown', 1, 100)
  send('pointermove', 2, 150)
  send('pointerup', 2, 150)
  send('pointermove', 1, 110)
  expect(view.emitted('shiftCard')).toEqual([['peak', 1]])
  send('lostpointercapture', 1, 110)
  send('pointermove', 1, 120)
  send('pointerdown', 3, 100)
  await view.setProps({ disabled: true })
  send('pointermove', 3, 130)
  await view.setProps({ disabled: false })
  send('pointermove', 3, 140)
  expect(view.emitted('shiftCard')).toEqual([['peak', 1]])
})

it('spreads the final two ruler ticks apart on the 15 s overview', () => {
  const view = mountTimeline(15)
  expect(view.findAll('span.absolute').map((tick) => tick.text())).toEqual([
    '0',
    '3',
    '6',
    '9',
    '12',
    '15',
  ])
})

it('shows named, time-stamped shortcuts for narrow events and zooms into their cards', async () => {
  const view = mountTimeline(60)
  const shortcut = view.get('button[aria-pressed="false"]')
  expect(shortcut.text()).toContain(i18n.global.t('film.events.kind.maxSpeed'))
  expect(shortcut.text()).toContain('8.0')
  Object.defineProperty(view.get('.overflow-x-auto').element, 'clientWidth', { value: 320 })
  await shortcut.trigger('click')
  expect(view.emitted('seek')).toEqual([[9]])
  expect(view.emitted('select')).toEqual([['peak']])
  expect(view.text()).toContain('16×')
})

it('keeps the playhead visible across orientation and length changes at high zoom', async () => {
  let resize = () => {}
  const disconnect = vi.fn<() => void>()
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(onResize: () => void) {
        resize = onResize
      }
      observe() {}
      disconnect = disconnect
    },
  )
  const view = mountTimeline(60)
  try {
    const el = view.get('.overflow-x-auto').element
    let w = 320
    Object.defineProperties(el, {
      clientWidth: { get: () => w },
      scrollWidth: { get: () => w * 16 },
    })
    await view.get('button[aria-pressed="false"]').trigger('click')
    await view.setProps({ currentT: 28 })
    w = 900
    resize()
    await nextTick()
    expect(el.scrollLeft).toBe(6270)
    await view.setProps({ script: { ...view.props('script'), durationS: 30 } })
    expect(el.scrollLeft).toBe(12990)
  } finally {
    view.unmount()
    vi.unstubAllGlobals()
  }
  expect(disconnect).toHaveBeenCalled()
})

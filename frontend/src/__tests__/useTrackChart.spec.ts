import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { h, nextTick, ref } from 'vue'
import {
  TRACK_CHART_SYNC_KEY,
  useTrackChart,
} from '@/features/activities/composables/useTrackChart'

// Keep uPlot's real scale conversion, event listeners and synchronized DOM overlays.
const clearRect = vi.fn<() => void>()
beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ addEventListener() {}, removeEventListener() {} }))
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  vi.stubGlobal(
    'Path2D',
    class {
      moveTo() {}
      lineTo() {}
      rect() {}
      arc() {}
      closePath() {}
    },
  )
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    clearRect,
    translate() {},
    rotate() {},
    beginPath() {},
    clip() {},
    fill() {},
    fillText() {},
    stroke() {},
    moveTo() {},
    lineTo() {},
    setLineDash() {},
    save() {},
    restore() {},
    fillRect() {},
  } as unknown as CanvasRenderingContext2D)
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(444)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(100)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    return new DOMRect(50, 10, parseFloat(this.style.width), parseFloat(this.style.height))
  })
})

const unmount: (() => void)[] = []
afterEach(() => {
  for (const cleanup of unmount.splice(0)) cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function setup() {
  const zoom = ref<[number, number] | null>(null)
  const active = ref<number | null>(null)
  const selection = ref<[number, number] | null>(null)
  const select = vi.fn<(range: [number, number]) => void>((range) => {
    selection.value = range
  })
  for (const showXAxis of [true, false]) {
    const wrapper = mount(
      {
        setup() {
          const el = ref<HTMLElement | null>(null)
          useTrackChart({
            el,
            data: () => [
              [0, 1, 2, 3, 4],
              [1, 2, 3, 4, 5],
            ],
            series: () => ({ stroke: 'currentColor' }),
            breaks: () => [],
            showXAxis,
            label: () => 'Speed',
            unit: () => 'km/h',
            distanceUnit: () => 'km',
            activeIndex: () => active.value,
            selection: () => selection.value,
            onHover: (index) => {
              active.value = index
            },
            onSelect: select,
            onClear: () => {
              selection.value = null
            },
            zoomRange: () => zoom.value,
          })
          return () => h('div', { ref: el })
        },
      },
      { attachTo: document.body },
    )
    unmount.push(() => wrapper.unmount())
  }
  const plots = (await import('uplot')).default.sync(TRACK_CHART_SYNC_KEY)
  await vi.waitFor(() => expect(plots.plots.filter((u) => u.status)).toHaveLength(2))
  const [chart, linked] = plots.plots
  const over = chart!.over
  for (const plot of plots.plots) plot.over.scrollIntoView = vi.fn<HTMLElement['scrollIntoView']>()
  over.setPointerCapture = vi.fn<(id: number) => void>()
  const send = (type: string, x: number, y = 30, pointerType = 'touch', pointerId = 1) =>
    over.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        pointerId,
        pointerType,
        isPrimary: pointerId === 1,
        clientX: x + 50,
        clientY: y,
      }),
    )
  clearRect.mockClear()
  return { zoom, active, selection, select, send, linked: linked!, over }
}

describe('linked chart gestures', () => {
  it('supports keyboard exploration, range selection, escape and linked zoom without changing indices', async () => {
    const { active, selection, over, zoom, linked } = await setup()
    const el = over.closest('[role=slider]')!
    const key = async (key: string, shiftKey = false) => {
      el.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey, bubbles: true }))
      await nextTick()
    }
    await key('Home')
    expect(active.value).toBe(0)
    await key('ArrowRight')
    await key('ArrowRight', true)
    await key('ArrowRight', true)
    expect(selection.value).toEqual([1, 3])
    zoom.value = [1, 3]
    await nextTick()
    expect(linked.scales.x?.min).toBe(1)
    expect(linked.scales.x?.max).toBe(3)
    await key('Home')
    expect(active.value).toBe(1)
    await key('Escape')
    expect(selection.value).toBeNull()
    expect(active.value).toBeNull()
    zoom.value = null
    await nextTick()
    expect(linked.scales.x?.min).toBe(0)
    expect(linked.scales.x?.max).toBe(4)
  })

  it('releases keyboard readings on blur without losing the range or a new touch pin', async () => {
    const { active, selection, over, linked, send } = await setup()
    over.focus()
    over.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true }))
    await nextTick()
    expect(active.value).toBe(1)
    linked.over.focus()
    await nextTick()
    expect(selection.value).toEqual([0, 1])
    expect(active.value).toBeNull()
    expect(linked.select.width).toBeCloseTo(100)

    over.focus()
    over.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }))
    send('pointerdown', 100)
    send('pointerup', 100)
    over.blur()
    expect(active.value).toBe(1)
  })

  it('keeps the focused graph in view when a keyboard selection adds the pinned actions', async () => {
    const { over, linked } = await setup()
    const reveal = over.scrollIntoView
    over.focus()
    await nextTick()
    expect(reveal).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ block: 'nearest' }))
    over.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true }))
    await nextTick()
    expect(reveal).toHaveBeenCalledTimes(2)
    over.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true }))
    await nextTick()
    expect(reveal).toHaveBeenCalledTimes(2)
    expect(linked.over.scrollIntoView).not.toHaveBeenCalled()
  })

  it.each(['touch', 'mouse', 'pen'])(
    'previews a reverse %s drag across charts, committing once',
    async (kind) => {
      const { selection, select, send, linked, over } = await setup()
      send('pointerdown', 300, 30, kind)
      send('pointermove', 115, 33, kind)
      expect(select).not.toHaveBeenCalled()
      expect(linked.select.left).toBeCloseTo(115)
      expect(linked.select.width).toBeCloseTo(185)
      send('pointerup', 115, 33, kind)
      send('lostpointercapture', 100, 33, kind)
      over.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
      await nextTick()
      expect(selection.value).toEqual([1, 3])
      expect(linked.select.left).toBeCloseTo(100)
      expect(linked.select.width).toBeCloseTo(200)
      expect(select).toHaveBeenCalledOnce()
      expect(clearRect).not.toHaveBeenCalled()
    },
  )

  it('pins a tap through touch leave and follows a later mouse hover without canvas paints', async () => {
    const { active, linked, select, send } = await setup()
    send('pointerdown', 100)
    send('pointerup', 101)
    send('pointerleave', 101)
    await nextTick()
    expect(active.value).toBe(1)
    expect(linked.cursor.idx).toBe(1)
    send('pointermove', 220, 30, 'mouse')
    await nextTick()
    expect(linked.cursor.idx).toBe(2)
    send('pointerleave', 220, 30, 'mouse')
    await nextTick()
    expect(active.value).toBeNull()
    expect(select).not.toHaveBeenCalled()
    expect(clearRect).not.toHaveBeenCalled()
  })

  it('leaves vertical scroll to the page and rolls back cancelled or multi-touch previews', async () => {
    const { selection, select, send, linked, over } = await setup()
    expect(over.style.touchAction).toContain('pan-y')
    selection.value = [0, 1]
    await nextTick()
    send('pointerdown', 30)
    send('pointermove', 40, 70)
    send('pointerup', 280, 80)
    for (const end of ['pointercancel', 'lostpointercapture', 'pointerdown']) {
      send('pointerdown', 100)
      send('pointermove', 400)
      expect(linked.select.width).toBeCloseTo(300)
      send(end, 250, 35, 'touch', end === 'pointerdown' ? 2 : 1)
      send('pointerup', 250)
      expect(linked.select.width).toBeCloseTo(100)
    }
    expect(select).not.toHaveBeenCalled()
    send('pointerdown', 200)
    send('pointerup', 450)
    expect(selection.value).toEqual([2, 4])
  })
})

import { describe, expect, it, vi } from 'vitest'
import { dashboardChannels, filmAscentAt, filmChannels } from '../filmContent'
import { drawFilmHud, type FilmHudContent, type FilmHudState } from '../filmHud'

function render(
  width: number,
  height: number,
  input: Partial<FilmHudContent>,
  frame: Partial<FilmHudState> = {},
) {
  const style = { addColorStop: vi.fn<CanvasGradient['addColorStop']>() }
  const labels: { text: string; font: string }[] = []
  const lines: number[][] = []
  const fills: string[] = []
  const target = {
    canvas: document.createElement('canvas'),
    fillStyle: '',
    fillRect() {
      fills.push(this.fillStyle)
    },
    drawImage: vi.fn<CanvasRenderingContext2D['drawImage']>(),
    font: '',
    globalAlpha: 1,
    measureText: (s: string) => ({ width: s.length * 16 }),
    fillText(text: string) {
      labels.push({ text, font: this.font })
    },
    createLinearGradient: () => style,
    createRadialGradient: () => style,
    lineTo: (...args: number[]) => lines.push(args),
    moveTo: (...args: number[]) => lines.push(args),
    roundRect: vi.fn<CanvasRenderingContext2D['roundRect']>(),
  }
  const ctx = new Proxy(target, {
    get: (obj, key) => Reflect.get(obj, key) ?? (() => {}),
  }) as unknown as CanvasRenderingContext2D
  const content: FilmHudContent = {
    title: 'Ride',
    subtitle: '',
    introLine: '',
    hook: '',
    placeAt: () => null,
    clockAt: () => null,
    units: 'metric',
    unit: (k) => k,
    label: (k) => k,
    channels: ['elevation', 'grade'],
    hasSpeed: true,
    profile: null,
    summary: [],
    events: new Map(),
    images: new Map(),
    attribution: '',
    brand: null,
    fontFamily: 'sans-serif',
    accent: '#ff9900',
    showDashboard: true,
    hudStyle: 'telemetry',
    ...input,
  }
  drawFilmHud(ctx, width, height, content, {
    t: 3,
    totalM: 100,
    map: null,
    dashboardAlpha: 1,
    cards: [],
    cursor: null,
    pins: [],
    sample: {
      distanceM: 50,
      elevationM: 246,
      gradePct: 5,
      speedKmh: 38.1,
      hr: null,
      power: null,
      cadence: null,
      lng: 0,
      lat: 0,
      timeS: 3,
    },
    ...frame,
  })
  return {
    labels,
    lines,
    fills,
    canvas: target.canvas,
    drawImage: target.drawImage,
    stops: style.addColorStop.mock.calls,
    roundRect: target.roundRect,
  }
}

describe('film overlays', () => {
  it.each([true, false])('identifies the scope of a speed record, segment = %s', (segment) => {
    const event = { kind: 'maxSpeed', id: 'peak', distanceM: 20, value: 42 } as const
    const { labels } = render(
      1080,
      1920,
      { segment, events: new Map([['peak', event]]) },
      {
        cards: [{ card: { id: 'peak', kind: 'maxSpeed', t0: 2, t1: 4 }, localT: 1, alpha: 1 }],
      },
    )
    expect(labels.map((l) => l.text)).toContain(segment ? 'segment · maxSpeed' : 'ride · maxSpeed')
  })

  it('keeps portrait telemetry within the right and bottom posting margins', () => {
    const { roundRect } = render(1080, 1920, {})
    const [x, y, w, h] = roundRect.mock.calls.find((args) => args[3] > 100)!
    expect(x + w).toBeLessThanOrEqual(1080 * 0.84)
    expect(y + h).toBeLessThanOrEqual(1920 * 0.8)
  })

  it('separates the floating clip readouts to leave the centre clear', () => {
    const { roundRect } = render(
      1080,
      1920,
      { clipFloating: true },
      {
        clip: { frame: null, frameSize: null, alpha: 1 },
      },
    )
    const panels = roundRect.mock.calls.filter((args) => args[3] > 80)
    expect(panels.some(([x, , w]) => x + w < 540)).toBe(true)
    expect(panels.some(([x]) => x > 540)).toBe(true)
  })

  it('leads a highlight with the opening line while keeping the original title visible', () => {
    const { labels } = render(
      1080,
      1920,
      { highlight: true, hook: 'What changed?' },
      {
        cards: [{ card: { kind: 'intro', id: 'intro', t0: 0, t1: 2 }, alpha: 1, localT: 0.85 }],
        dashboardAlpha: 0,
      },
    )
    const lead = labels.find((l) => l.text === 'What changed?')
    expect(lead?.font).toContain('64px')
    expect(labels.find((l) => l.text === 'Ride')).toBeDefined()
  })

  it('promotes the opening line to the main heading when the title is hidden', () => {
    const { labels } = render(
      1080,
      1920,
      { title: '', hook: 'Just the climb' },
      {
        cards: [{ card: { kind: 'intro', id: 'intro', t0: 0, t1: 2 }, alpha: 1, localT: 0.85 }],
        dashboardAlpha: 0,
      },
    )
    expect(labels.find((l) => l.text === 'Just the climb')?.font).toContain('64px')
  })

  it('fades the map under the dashboard at a distant restart', () => {
    const normal = render(1920, 1080, {})
    const faded = render(1920, 1080, {}, { mapFade: 1 })
    expect(faded.fills).toContain('#0b121c')
    expect(normal.fills).not.toContain('#0b121c')
    expect(faded.labels).toEqual(normal.labels)
  })

  it.each([
    [1920, 1080],
    [1080, 1920],
  ])('keeps the route inset square at %i × %i', (w, h) => {
    const { lines } = render(
      w,
      h,
      {
        showDashboard: false,
        clipInset: 'route',
        miniRoute: { x: [0, 1, 1, 0], y: [0, 0, 1, 1], d: [0, 33, 67, 100], breaks: [] },
      },
      { clip: { frame: null, frameSize: null, alpha: 1 } },
    )
    const span = (i: number) =>
      Math.max(...lines.map((p) => p[i]!)) - Math.min(...lines.map((p) => p[i]!))
    expect(span(0)).toBeGreaterThan(100)
    expect(span(0)).toEqual(span(1))
  })
  it.each([
    [1920, 1080],
    [1080, 1920],
  ])('gives speed priority at %i × %i', (w, h) => {
    const { labels } = render(w, h, {})
    const size = (digit: string) =>
      Number(labels.find((l) => l.text === digit)?.font.match(/(\d+)px/)?.[1])
    expect(size('8')).toBeGreaterThanOrEqual(54)
    expect(size('8')).toBeGreaterThan(size('5'))
  })
  it.each([
    [1920, 1080, false, 'rgba(8,12,22,0.45)'],
    [1080, 1920, true, 'rgba(8,12,22,0.68)'],
  ] as const)('frosts only the live telemetry area at %i × %i', (width, height, light, tint) => {
    const map = document.createElement('canvas')
    const blur = {
      filter: 'none',
      clearRect: vi.fn<CanvasRenderingContext2D['clearRect']>(),
      drawImage: vi.fn<CanvasRenderingContext2D['drawImage']>(),
    }
    const getContext = vi
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue(blur as unknown as CanvasRenderingContext2D)
    try {
      const dock = render(width, height, { isLightBasemap: light }, { map })
      expect(dock.fills).toContain(tint)
      expect(dock.stops).toContainEqual([0, 'rgba(255,255,255,0.34)'])
      const [source, x, y, w, h, , , bw, bh] = blur.drawImage.mock.calls[0]!
      expect(source).toBe(map)
      expect(blur.filter).toContain('blur(7px)')
      expect(bw).toBe(Math.round(w / 4))
      expect(bh).toBe(Math.round(h / 4))
      const [left, top, panelW, panelH] = dock.roundRect.mock.calls.find((args) => args[3] > 100)!
      // Include pixels outside the rim so the blur has no strip of sharp map at the edge.
      expect(x).toBeLessThan(left)
      expect(y).toBeLessThan(top)
      expect(x + w).toBeGreaterThan(left + panelW)
      expect(y + h).toBeGreaterThan(top + panelH)
      expect(dock.drawImage).toHaveBeenCalledWith(expect.any(HTMLCanvasElement), x, y, w, h)
      blur.drawImage.mockClear()
      render(width, height, { hudStyle: 'minimal' }, { map })
      expect(blur.drawImage).not.toHaveBeenCalled()
      const video = render(
        width,
        height,
        { clipInset: 'off' },
        { map, clip: { frame: map, frameSize: { width, height }, alpha: 1 } },
      )
      expect(blur.drawImage).toHaveBeenCalledTimes(1)
      expect(blur.drawImage.mock.calls[0]![0]).toBe(video.canvas)
    } finally {
      getContext.mockRestore()
    }
  })
  it('does not draw an empty telemetry panel when all sources are absent', () => {
    const { roundRect } = render(1080, 1920, { channels: [], hasSpeed: false })
    expect(roundRect.mock.calls.every((args) => args[3] < 10)).toBe(true)
  })
  it('does not connect an earlier speed record to the moving rider', () => {
    const event = { kind: 'maxSpeed', id: 'peak', distanceM: 20, value: 42 } as const
    const { lines } = render(
      1920,
      1080,
      { events: new Map([['peak', event]]), showDashboard: false },
      {
        cursor: { x: 951, y: 600 },
        cards: [{ card: { id: 'peak', kind: 'maxSpeed', t0: 2, t1: 4 }, localT: 1, alpha: 1 }],
      },
    )
    expect(lines.some(([x, y]) => x === 951 && y! > 500)).toBe(false)
  })
  it('selects only measured channels for each cut and respects manual overrides', () => {
    const channels = ['distance', 'elevation', 'grade', 'hr', 'power', 'cadence'] as const
    expect(dashboardChannels(channels, 'documentary', null)).toEqual(['distance', 'ascent'])
    expect(dashboardChannels(channels, 'climb', null)).toEqual(['grade', 'elevation', 'power'])
    expect(dashboardChannels(channels, 'beat', null)).toEqual(['power', 'hr'])
    expect(dashboardChannels(['distance', 'cadence'], 'beat', null)).toEqual([
      'cadence',
      'distance',
    ])
    expect(dashboardChannels(['distance'], 'climb', null)).toEqual(['distance'])
    expect(dashboardChannels(channels, 'climb', 'minimal')).toEqual(['distance', 'ascent'])
    expect(dashboardChannels(channels, 'beat', 'telemetry')).toEqual(channels)
  })
  it('fades the top shade with the clip, without a step on its first frame', () => {
    const shadeAt = (alpha: number) => {
      const { stops } = render(
        1920,
        1080,
        { clipInset: 'off' },
        {
          clip: { frame: null, frameSize: null, alpha },
        },
      )
      const top = stops.find(([position]) => position === 0.54)![1]
      return Number(top.split(',').at(-1)!.replace(')', ''))
    }
    expect(shadeAt(0.01)).toBeCloseTo(shadeAt(0), 3)
    expect(shadeAt(0.5)).toBeGreaterThan(shadeAt(0))
    expect(shadeAt(0.5)).toBeLessThan(shadeAt(1))
  })
  it('does not infer a usable grade channel from elevation alone', () => {
    const p = {
      index: 0,
      lng: 1,
      lat: 1,
      distanceM: 0,
      elevationM: 100,
      gradePct: null,
      speedKmh: null,
      hr: null,
      power: null,
      cadence: null,
      bearing: 0,
      timeS: 0,
    }
    expect(filmChannels([p])).toEqual(['distance', 'elevation'])
    expect(filmChannels([{ ...p, gradePct: 0 }])).toContain('grade')
  })
  it('counts only visible uphill legs without bridging missing data or GPS breaks', () => {
    const at = filmAscentAt(
      [10, 20, 12, 200, 204, null, 400, 401].map((elevationM, i) => ({
        distanceM: 10 * i,
        elevationM,
        breakBefore: i === 3,
      })),
    )
    expect(at(5)).toBe(5)
    expect(at(20)).toBe(10)
    expect(at(30)).toBe(10)
    expect(at(70)).toBe(15)
  })
})

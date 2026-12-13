import { describe, it, expect } from 'vitest'
import { MercatorCoordinate } from 'maplibre-gl'
import { fitZoom, makeScene, localMatrix, project } from '@/utils/rideRibbon/geometry'
import { heatRgb } from '@/utils/rideRibbon/heatColor'
import { loadSample, type SampleData } from '../samples'

const fixture: SampleData = {
  paths: [
    [1, 5, 20].map((value, i) => ({ lng: 117 + i * 0.01, lat: 40, value, distanceM: i * 850 })),
  ],
  min: 1,
  max: 20,
  distanceM: 1700,
}
describe('trace geometry', () => {
  it('interpolates a continuous heat ramp, including the old cutoff levels', () => {
    const levels = Array.from({ length: 101 }, (_, i) => 0.22 + i * 0.0078)
    const colors = levels.map(heatRgb)
    expect(new Set(colors.map((rgb) => rgb.join(','))).size).toBeGreaterThan(98)
    for (const [i, color] of colors.slice(1).entries()) {
      expect(Math.max(...color.map((v, j) => Math.abs(v - colors[i]![j]!)))).toBeLessThan(10)
    }
  })
  it('blends the loop continuously through both joins and the start without changing counts', async () => {
    const data = await loadSample('repeat')
    const scene = makeScene(data, 'heat')
    const path = scene.paths[0]!
    expect(scene.paths).toHaveLength(1)
    expect(path[0]!.level).toBeCloseTo(path[path.length - 1]!.level, 8)
    expect(path[0]!.top).toBeCloseTo(path[path.length - 1]!.top, 8)
    expect(path[0]!.level).toBeGreaterThan(Math.sqrt(1 / 20))
    expect(path[0]!.level).toBeLessThan(1)
    expect([...new Set(path.map((p) => p.value))]).toEqual([1, 5, 20])
    for (const run of data.paths) {
      const mid = run[Math.floor(run.length / 2)]!
      expect(path.find((p) => p.distanceM === mid.distanceM)?.level).toBeCloseTo(
        Math.sqrt(mid.value / 20),
        2,
      )
    }
    const delta = path.slice(1).map((p, i) => Math.abs(p.level - path[i]!.level))
    expect(Math.max(...delta)).toBeLessThan(0.02)
    expect(delta.filter((d) => d > 0.0001).length).toBeGreaterThan(path.length * 0.6)
  })
  it('smooths consecutive short peaks by distance at the grid scale without editing ride data', () => {
    // A 300 m run spans about 16 pixels at z12 near the equator.
    const runs = [1, 20, 1, 20, 1].map((value, run) =>
      Array.from({ length: 13 }, (_, index) => {
        const distanceM = run * 300 + index * 25
        return { lng: distanceM / 111195, lat: 0, distanceM, value, trackId: 'ride' }
      }),
    )
    const data = { paths: runs, min: 1, max: 20, distanceM: 1500, heatGridLevel: 12 }
    const scene = makeScene(data, 'heat')
    const path = scene.paths[0]!
    expect(path).toHaveLength(61)
    expect(path[18]).toMatchObject({
      distanceM: 450,
      trackId: 'ride',
      value: 20,
      lng: 450 / 111195,
    })
    expect(path[30]!.value).toBe(1)
    expect(path[18]!.level).toBeGreaterThan(path[30]!.level)
    expect(path[18]!.level).toBeLessThan(0.85)
    expect(path[30]!.level).toBeGreaterThan(0.35)
    expect(path[42]!.level).toBeCloseTo(path[18]!.level)
    expect(path[42]!.top).toBeCloseTo(path[18]!.top)
    expect(path[0]!.level).toBeCloseTo(Math.sqrt(1 / 20))
    expect(
      Math.max(...path.slice(1).map((p, index) => Math.abs(p.level - path[index]!.level))),
    ).toBeLessThan(0.06)
    // Closer in, the same stretch has room to reach the full plateau.
    const close = makeScene({ ...data, heatGridLevel: 13 }, 'heat')
    expect(close.paths[0]![18]!.level).toBeGreaterThan(0.97)
  })
  it('spreads tightly spaced heat changes across nearby runs without moving the GPS points', () => {
    const edges = [0, 600, 605, 610, 615, 1215]
    const runs = [1, 5, 20, 5, 20].map((value, i) => {
      const start = edges[i]!
      return Array.from({ length: 1 + (edges[i + 1]! - start) / 5 }, (_, j) => {
        const distanceM = start + 5 * j
        return { distanceM, value, lng: distanceM / 111195, lat: 0, trackId: 'ride' }
      })
    })
    const data = { paths: runs, min: 1, max: 20, distanceM: 1215, heatGridLevel: 12 }
    const path = makeScene(data, 'heat').paths[0]!
    expect(path).toHaveLength(244)
    expect(path.slice(120, 124).map((p) => p.value)).toEqual([5, 20, 5, 20])
    expect(path.every((p, i) => p.distanceM === 5 * i && p.lng === (5 * i) / 111195)).toBe(true)
    expect(path[0]!.level).toBeCloseTo(Math.sqrt(1 / 20))
    expect(path[path.length - 1]!.level).toBeCloseTo(1)
    // The entire cluster is narrower than one pixel at z12. No individual sample
    // should carry more of the ramp than the equivalent 25 m step in the test above.
    const steps = path.slice(1).map((p, i) => p.level - path[i]!.level)
    expect(Math.max(...steps)).toBeLessThan(0.012)
    expect(Math.min(...steps)).toBeGreaterThanOrEqual(-1e-9)
  })
  it('wraps tight transitions at the seam of a loop without sampling a neighbouring ride', () => {
    const runs = [1, 5, 20, 20].map((value, i) =>
      Array.from({ length: 9 }, (_, j) => {
        const k = i * 8 + j
        const angle = (2 * Math.PI * (k % 32)) / 32
        return {
          distanceM: 5 * k,
          lng: Math.cos(angle) / 4000,
          lat: Math.sin(angle) / 4000,
          value,
          trackId: 'loop',
        }
      }),
    )
    const next = runs[0]!.map((p) => ({ ...p, trackId: 'next', distanceM: p.distanceM + 160 }))
    const data = { paths: [...runs, next], min: 1, max: 20, distanceM: 200, heatGridLevel: 13 }
    const { paths } = makeScene(data, 'heat')
    expect(paths).toHaveLength(2)
    const loop = paths[0]!
    expect(loop[0]!.top).toBe(loop[loop.length - 1]!.top)
    expect(
      Math.max(...loop.slice(1).map((p, i) => Math.abs(p.level - loop[i]!.level))),
    ).toBeLessThan(0.04)
    expect(paths[1]!.every((p) => p.level === Math.sqrt(1 / 20))).toBe(true)
    const elevation = makeScene(data, 'elevation')
    expect(elevation.paths).toHaveLength(data.paths.length)
    expect(elevation.paths[2]![0]!.top - elevation.paths[0]![0]!.top).toBeCloseTo(19)
  })
  it('keeps the heat profile stable when a run measures a rounding error below the grid width', () => {
    const scale = MercatorCoordinate.fromLngLat([0, 0]).meterInMercatorCoordinateUnits()
    const width = 18 / (512 * 2 ** 12 * scale)
    const paths = [1, 20].map((value, i) =>
      [0, 0.5, 1].map((j) => {
        const d = (i + j) * (width - 1e-10)
        return { value, lng: d / 111195, lat: 0, distanceM: 1_000_000 + d }
      }),
    )
    const data = { paths, min: 1, max: 20, distanceM: paths[1]![2]!.distanceM, heatGridLevel: 12 }
    const path = makeScene(data, 'heat').paths[0]!
    expect(path[0]!.level).toBeCloseTo(Math.sqrt(1 / 20), 8)
    expect(path[path.length - 1]!.level).toBeCloseTo(1, 8)
  })
  it('leaves distant long gradients unchanged on the same ride', () => {
    const run = (start: number, end: number, value: number) =>
      Array.from({ length: 1 + (end - start) / 5 }, (_, i) => {
        const distanceM = start + i * 5
        return { value, distanceM, lng: distanceM / 111195, lat: 0 }
      })
    const paths = [run(5, 1505, 1), run(1505, 3005, 20)]
    const data = { paths, min: 1, max: 20, distanceM: 3005, heatGridLevel: 12 }
    const base = makeScene(data, 'heat').paths[0]!
    const extended = makeScene({ ...data, paths: [run(0, 5, 20), ...paths] }, 'heat').paths[0]!
    expect(extended.slice(201).map((p) => p.level)).toEqual(base.slice(200).map((p) => p.level))
  })
  it('keeps heat paths separated across real breaks', () => {
    const separate = fixture.paths[0]!.map((p) => ({ ...p, lat: 41 }))
    const scene = makeScene({ ...fixture, paths: [...fixture.paths, separate] }, 'heat')
    expect(scene.paths).toHaveLength(2)
    expect(scene.paths[0]![fixture.paths[0]!.length - 1]!.level).toBe(1)
    expect(scene.paths[1]![0]!.level).toBeCloseTo(Math.sqrt(1 / 20))
  })
  it('keeps height when terrain is disabled, and anchors footprint to the floor', () => {
    const scene = makeScene(fixture, 'heat')
    const [a, b, c] = scene.paths[0]!
    expect(a!.top).toBeGreaterThan(0)
    expect(a!.top).toBeLessThan(b!.top)
    expect(b!.top).toBeLessThan(c!.top)
    expect(c!.ground).toBe(0)
    expect(makeScene(fixture, 'heat', () => 125).paths[0]![2]!.top).toBeCloseTo(c!.top + 125)
  })
  it('uses measured relief and one constant clearance even on uneven terrain', () => {
    const path = makeScene(fixture, 'elevation', (p) => (p.value === 5 ? 300 : 20)).paths[0]!
    expect(path[2]!.top - path[0]!.top).toBeCloseTo(19)
    expect(path.every((p) => p.top > p.ground)).toBe(true)
    expect(
      makeScene(fixture, 'elevation').paths[0]![1]!.top -
        makeScene(fixture, 'elevation').paths[0]![0]!.top,
    ).toBeCloseTo(4)
  })
  it('does not bridge gaps and rejects unusable geometry', () => {
    expect(
      makeScene({ ...fixture, paths: [...fixture.paths, ...fixture.paths] }, 'elevation').paths,
    ).toHaveLength(2)
    expect(() => makeScene({ ...fixture, paths: [] }, 'heat')).toThrow('Empty trace')
  })
  it('fits both the crest and the base in a tilted camera', () => {
    const scene = makeScene(fixture, 'heat')
    const zoom = fitZoom(scene, 390, 600, 0, 55)
    const orbit = fitZoom(scene, 390, 600, null, 55)
    for (let a = 0; a < 360; a += 10)
      expect(orbit).toBeLessThanOrEqual(fitZoom(scene, 390, 600, a, 55) + 1e-7)
    const ppm = 512 * 2 ** zoom * scene.origin.scale
    expect(ppm * scene.span).toBeLessThan(350)
    expect(ppm * scene.span).toBeGreaterThan(230)
    expect(fitZoom(scene, 390, 600, 0, 55)).toBeLessThan(fitZoom(scene, 1200, 600, 0, 55))
  })
  it('projects local metre coordinates around a high precision origin', () => {
    const m = localMatrix([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], {
      x: 0.5,
      y: 0.25,
      scale: 0.01,
    })
    expect(project(m, { x: 0, y: 0, top: 1 }, 800, 400)).toMatchObject({ x: 600, y: 150 })
    expect(project(m, { x: 25, y: 0, top: 1 }, 800, 400)!.x).toBeCloseTo(700)
  })
})

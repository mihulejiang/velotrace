type RGB = readonly [number, number, number]
type Ramp = readonly [number, RGB][]

/** Shared display stops on the square-root scale of the 1/5/20 ride comparison. */
const ramp: Ramp = [
  [Math.sqrt(1 / 20), [112, 122, 255]],
  [0.36, [192, 89, 244]],
  [0.5, [255, 77, 121]],
  [0.74, [255, 119, 71]],
  [1, [255, 186, 36]],
]

const altitude: Ramp = [
  [0, [10, 191, 201]],
  [0.5, [112, 255, 161]],
  [1, [255, 209, 84]],
]

// Monotone Hermite interpolation. Share the slope at each stop, flattening
// only channels that change direction, so e.g. green peaks without clipping.
function interpolate(stops: Ramp, level: number): RGB {
  const i = stops.findIndex(([stop]) => stop >= level)
  if (i === -1) return stops[stops.length - 1]![1]
  if (i === 0 || stops[i]![0] === level) return stops[i]![1]
  const [a, left] = stops[i - 1]!
  const [b, right] = stops[i]!
  const t = (level - a) / (b - a)
  function channel(c: 0 | 1 | 2) {
    function slope(j: number) {
      const [x, start] = stops[j]!
      const [y, end] = stops[j + 1]!
      return (end[c] - start[c]) / (y - x)
    }
    function tangent(j: number) {
      if (j === 0) return slope(0)
      if (j === stops.length - 1) return slope(j - 1)
      const u = slope(j - 1)
      const v = slope(j)
      return u * v > 0 ? (2 * u * v) / (u + v) : 0
    }
    const delta = right[c] - left[c]
    const bend = (1 - t) * tangent(i - 1) - t * tangent(i)
    return left[c] + delta * t * t * (3 - 2 * t) + (b - a) * t * (1 - t) * bend
  }
  return [channel(0), channel(1), channel(2)]
}

/** Sample the same heat scale for the profile, legend and projected strip. */
export function heatRgb(level: number): RGB {
  return interpolate(ramp, level)
}

export const heatFloor = ramp[0]![0]

/**
 * Scale each map's actual ride range onto the full square-root palette.
 * @param count - Number of rides at this point.
 * @param max - The largest ride count on this map.
 * @returns The visible heat level, keeping single rides low and cool.
 */
export function heatLevel(count: number, max: number) {
  if (max <= 1) return heatFloor
  return heatFloor + (1 - heatFloor) * ((Math.sqrt(count) - 1) / (Math.sqrt(max) - 1))
}
/** Position of the five-ride label on the ramp. */
export const fiveRidePosition = ((Math.sqrt(5 / 20) - heatFloor) / (1 - heatFloor)) * 100 + '%'

// Interpolate a scalar across the triangles, then sample this small table per
// fragment. Even a single long segment can pass through every intermediate hue.
export const paletteSteps = 64
function sample(stops: Ramp, steps: number) {
  const low = stops[0]![0]
  return Array.from({ length: steps + 1 }, (_, i) =>
    interpolate(stops, low + ((1 - low) * i) / steps),
  )
}
function palette(stops: Ramp) {
  return Float32Array.from(sample(stops, paletteSteps).flat(), (v) => v / 255)
}
export const heatPalette = palette(ramp)
export const elevationPalette = palette(altitude)

/** Equally spaced stops on the same curves for CSS, SVG and canvas. */
function colors(stops: Ramp, steps: number) {
  return sample(stops, steps).map(
    (rgb) => '#' + rgb.map((v) => Math.round(v).toString(16).padStart(2, '0')).join(''),
  )
}
export const elevationRamp = colors(altitude, 16)
export const elevationLegend = 'linear-gradient(to right, ' + elevationRamp.join(', ') + ')'
export const heatLegend = 'linear-gradient(to right, ' + colors(ramp, 32).join(', ') + ')'

/** A single isolated ride has only the lowest colour on the legend. */
export function heatGradient(maxCount: number) {
  if (maxCount > 1) return heatLegend
  const low = 'rgb(' + ramp[0]![1].join(' ') + ')'
  return 'linear-gradient(to right, ' + low + ', ' + low + ')'
}

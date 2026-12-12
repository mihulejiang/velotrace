/** Shared display stops on the square-root scale of the 1/5/20 ride comparison. */
const ramp: [number, [number, number, number]][] = [
  [Math.sqrt(1 / 20), [112, 122, 255]],
  [0.36, [192, 89, 244]],
  [0.5, [255, 77, 121]],
  [0.74, [255, 119, 71]],
  [1, [255, 186, 36]],
]

/**
 * Interpolate the same RGB channels for the WebGL strip and the profile.
 * @param level - Smoothed square-root heat level.
 * @returns Red, green and blue in the 0–255 range.
 */
export function heatRgb(level: number): readonly [number, number, number] {
  const next = ramp.findIndex(([stop]) => stop >= level)
  if (next === -1) return ramp[ramp.length - 1]![1]
  if (next === 0) return ramp[0]![1]
  const [a, left] = ramp[next - 1]!
  const [b, right] = ramp[next]!
  const t = (level - a) / (b - a)
  return [
    left[0] + (right[0] - left[0]) * t,
    left[1] + (right[1] - left[1]) * t,
    left[2] + (right[2] - left[2]) * t,
  ]
}

const min = ramp[0]![0]

/**
 * Scale each map's actual ride range onto the full square-root palette.
 * @param count - Number of rides at this point.
 * @param max - The largest ride count on this map.
 * @returns The visible heat level, keeping single rides low and cool.
 */
export function heatLevel(count: number, max: number) {
  if (max <= 1) return min
  return min + (1 - min) * ((Math.sqrt(count) - 1) / (Math.sqrt(max) - 1))
}
/** Position of the five-ride label on the ramp. */
export const fiveRidePosition = ((Math.sqrt(5 / 20) - min) / (1 - min)) * 100 + '%'
/** Color key matching the full visible range of the sample. */
export const heatLegend =
  'linear-gradient(to right, ' +
  ramp
    .map(([level, rgb]) => `rgb(${rgb.join(' ')}) ${(100 * (level - min)) / (1 - min)}%`)
    .join(', ') +
  ')'

/** A single isolated ride has only the lowest colour on the legend. */
export function heatGradient(maxCount: number) {
  if (maxCount > 1) return heatLegend
  const low = 'rgb(' + ramp[0]![1].join(' ') + ')'
  return 'linear-gradient(to right, ' + low + ', ' + low + ')'
}

/** Elevation stops shared by the SVG and canvas profiles, from valley to crest. */
export const elevationRamp = ['#0abfc9', '#70ffa1', '#ffd154'] as const

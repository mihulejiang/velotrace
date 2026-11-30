/** Geometry and readings for the training charts. Pure: no DOM, no i18n. */

import type { PowerBest, TrainingLoadDay } from '@/features/training/types'

/** Shortest and longest duration the power-curve x axis spans, in seconds. */
const CURVE_MIN_S = 1
const CURVE_MAX_S = 3600

/** Where a duration sits on the power curve's logarithmic x axis, 0–1. */
export function curveX(seconds: number): number {
  const clamped = Math.min(CURVE_MAX_S, Math.max(CURVE_MIN_S, seconds))
  return Math.log(clamped / CURVE_MIN_S) / Math.log(CURVE_MAX_S / CURVE_MIN_S)
}

/** A "nice" ceiling for an axis: the next 1, 2, 2.5 or 5 × 10ⁿ at or above `value`. */
export function niceCeiling(value: number): number {
  if (value <= 0) return 1
  const magnitude = 10 ** Math.floor(Math.log10(value))
  for (const step of [1, 2, 2.5, 5, 10]) {
    if (step * magnitude >= value) return step * magnitude
  }
  return 10 * magnitude
}

/** One or more power curves drawn on a shared scale. */
export interface CurveGeometry {
  /** Top of the y axis, in watts. */
  maxWatts: number
  /** SVG path per curve, in the order given. */
  paths: string[]
  /** Dot per point of the first curve. */
  dots: { x: number; y: number; point: PowerBest }[]
}

/**
 * Lays power curves out in a `width` × `height` box: log-scaled duration across, watts up.
 *
 * @param curves - The curves, each shortest duration first.
 * @param width - Box width.
 * @param height - Box height.
 * @returns The scale and the paths.
 */
export function curveGeometry(curves: PowerBest[][], width: number, height: number): CurveGeometry {
  const top = niceCeiling(Math.max(0, ...curves.flat().map((point) => point.watts)) * 1.05)
  const project = (point: PowerBest) => ({
    x: curveX(point.durationSeconds) * width,
    y: height - (point.watts / top) * height,
  })
  const paths = curves.map((curve) =>
    curve
      .map((point, i) => {
        const { x, y } = project(point)
        return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`
      })
      .join(' '),
  )
  const dots = (curves[0] ?? []).map((point) => ({ ...project(point), point }))
  return { maxWatts: top, paths, dots }
}

/** The training-load chart: daily load bars with fitness and fatigue lines, and form below. */
export interface LoadGeometry {
  /** Top of the daily-load axis (the bars), in TSS points. */
  maxLoad: number
  /** Top of the fitness and fatigue axis (the lines), in TSS points per day. */
  maxTrend: number
  /** Largest absolute form, which the form band spans either side of zero. */
  formSpan: number
  bars: { x: number; y: number; w: number; h: number }[]
  fitness: string
  fatigue: string
  /** Form as a line, and the y of zero in the form band. */
  form: string
  formZeroY: number
}

/**
 * Lays the daily series out: the load box is `height` tall, the form band `formHeight` below it. Bars and
 * lines share the box but not the scale.
 *
 * @param days - One entry per day, oldest first.
 * @param width - Box width.
 * @param height - Load box height.
 * @param formHeight - Form band height.
 * @returns The scale and the shapes.
 */
export function loadGeometry(
  days: TrainingLoadDay[],
  width: number,
  height: number,
  formHeight: number,
): LoadGeometry {
  // Daily loads are spiky and the averages smooth, so each gets its own axis, as training-load charts do.
  const maxLoad = niceCeiling(Math.max(10, ...days.map((d) => d.load)))
  const maxTrend = niceCeiling(Math.max(10, ...days.flatMap((d) => [d.fitness, d.fatigue])))
  const formSpan = niceCeiling(Math.max(5, ...days.map((d) => Math.abs(d.form))))
  const step = days.length > 0 ? width / days.length : width
  const x = (i: number) => step * i + step / 2
  const y = (value: number) => height - (value / maxLoad) * height
  const trendY = (value: number) => height - (value / maxTrend) * height
  const line = (pick: (d: TrainingLoadDay) => number, toY: (v: number) => number) =>
    days
      .map((d, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${toY(pick(d)).toFixed(1)}`)
      .join(' ')
  const formZeroY = height + formHeight / 2
  const formY = (value: number) => formZeroY - (value / formSpan) * (formHeight / 2)
  return {
    maxLoad,
    maxTrend,
    formSpan,
    bars: days
      .map((d, i) => ({ d, i }))
      .filter(({ d }) => d.load > 0)
      .map(({ d, i }) => ({
        x: step * i + step * 0.15,
        y: y(d.load),
        w: step * 0.7,
        h: height - y(d.load),
      })),
    fitness: line((d) => d.fitness, trendY),
    fatigue: line((d) => d.fatigue, trendY),
    form: line((d) => d.form, formY),
    formZeroY,
  }
}

/** How fresh a form value reads, by the usual training-stress-balance bands. */
export type FormZone = 'fresh' | 'neutral' | 'productive' | 'overreaching'

/**
 * Names the band a form value falls in: above 5 fresh, −10 to 5 neutral, −30 to −10 productive training,
 * below −30 overreaching. These are rules of thumb, not physiology.
 *
 * @param form - Fitness minus fatigue.
 * @returns The band.
 */
export function formZone(form: number): FormZone {
  if (form > 5) return 'fresh'
  if (form >= -10) return 'neutral'
  if (form >= -30) return 'productive'
  return 'overreaching'
}

/** Index of the day nearest a horizontal position in a chart `width` wide. */
export function dayIndexAt(offsetX: number, width: number, count: number): number {
  if (count <= 0 || width <= 0) return -1
  return Math.min(count - 1, Math.max(0, Math.floor((offsetX / width) * count)))
}

/** The duration split into the largest whole unit it fills: `[value, unit]`. */
export function durationParts(seconds: number): [number, 's' | 'min' | 'h'] {
  if (seconds >= 3600 && seconds % 3600 === 0) return [seconds / 3600, 'h']
  if (seconds >= 60 && seconds % 60 === 0) return [seconds / 60, 'min']
  return [seconds, 's']
}

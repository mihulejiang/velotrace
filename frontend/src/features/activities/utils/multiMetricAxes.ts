/** Metrics the multi-metric telemetry chart can overlay. */
export type OverlayMetric = 'elevation' | 'grade' | 'speed' | 'hr' | 'power' | 'cadence'

export interface MetricAxis {
  /** Chart.js scale id the metric's dataset binds to. */
  id: string
  position: 'left' | 'right'
  /** Whether ticks are shown; hidden axes still scale their own metric. */
  display: boolean
  /** Whether this axis draws the background grid. */
  drawGrid: boolean
}

/**
 * Lays out one y axis per selected metric so each metric scales to its own range
 * (grade ±10 % stays readable next to 800 W of power). Elevation is the filled
 * background series on the left; the right side shows ticks only when a single
 * other metric is selected, since stacked right axes would crowd the chart.
 *
 * @param selected - Metrics currently drawn, in dataset order.
 * @returns Axis layout keyed by metric.
 */
export function metricAxes(
  selected: readonly OverlayMetric[],
): Partial<Record<OverlayMetric, MetricAxis>> {
  const hasElevation = selected.includes('elevation')
  const others = selected.filter((m) => m !== 'elevation')
  const axes: Partial<Record<OverlayMetric, MetricAxis>> = {}
  if (hasElevation) {
    axes.elevation = { id: 'y-elevation', position: 'left', display: true, drawGrid: true }
  }
  others.forEach((metric, i) => {
    axes[metric] = {
      id: `y-${metric}`,
      position: 'right',
      display: others.length === 1,
      drawGrid: !hasElevation && i === 0,
    }
  })
  return axes
}

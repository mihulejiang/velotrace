/**
 * Shared Chart.js theming: one series palette drawn from the design tokens and
 * Chart.js defaults (tick/label colour, grid colour, font) that follow the
 * light/dark theme. Imported only by chart modules, so Chart.js stays out of
 * the main bundle.
 */
import { watch } from 'vue'
import { Chart } from 'chart.js'

import { useTheme } from '@/composables/useTheme'
import { themeColor } from '@/lib/themeColor'

/** Series palette for charts without per-metric colours, brand teal first. */
export const DEFAULT_CHART_PALETTE: readonly string[] = (
  [
    '--color-brand',
    '--color-info',
    '--color-effort',
    '--color-hr',
    '--color-cadence',
    '--color-goal',
  ] as const
).map(themeColor)

/**
 * Copies the current theme's chrome tokens into the Chart.js defaults and
 * redraws live charts, so axes and grids stay legible in both themes.
 */
export function applyChartTheme(): void {
  const style = getComputedStyle(document.documentElement)
  const read = (name: string) => style.getPropertyValue(name).trim()
  Chart.defaults.color = read('--muted-foreground') || Chart.defaults.color
  Chart.defaults.borderColor = read('--border') || Chart.defaults.borderColor
  Chart.defaults.font.family = read('--font-sans') || Chart.defaults.font.family

  // Tooltips match the app's floating surfaces (menus, popovers) instead of
  // Chart.js's default black box.
  const tooltip = Chart.defaults.plugins.tooltip
  tooltip.backgroundColor = read('--popover') || tooltip.backgroundColor
  tooltip.titleColor = read('--popover-foreground') || tooltip.titleColor
  tooltip.bodyColor = read('--popover-foreground') || tooltip.bodyColor
  tooltip.footerColor = read('--muted-foreground') || tooltip.footerColor
  tooltip.borderColor = read('--border') || tooltip.borderColor
  tooltip.borderWidth = 1
  tooltip.cornerRadius = 8
  tooltip.padding = 10
  tooltip.boxPadding = 4
  tooltip.titleFont = { weight: 500 }
  tooltip.usePointStyle = true
  for (const chart of Object.values(Chart.instances)) {
    chart.update('none')
  }
}

let installed = false

/** Applies the chart theme now and again on every theme switch. Idempotent. */
export function installChartTheme(): void {
  if (installed) return
  installed = true
  watch(useTheme().theme, applyChartTheme, { immediate: true, flush: 'post' })
}

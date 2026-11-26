import { parseIsoDate, todayIsoDate, toIsoDate } from '@/utils/datetime'

export type HeatmapDatePreset = 'all' | 'year' | '90d' | '30d' | 'custom'

const MS_PER_DAY = 24 * 60 * 60 * 1000

/**
 * Resolves a heatmap date preset to an inclusive `YYYY-MM-DD` range anchored on
 * the viewer's local calendar date.
 *
 * @param preset - Selected date preset.
 * @param customStart - Custom start date (`YYYY-MM-DD` or empty) for `custom`.
 * @param customEnd - Custom end date (`YYYY-MM-DD` or empty) for `custom`.
 * @param today - The local date that counts as today.
 * @returns Start and end dates; `null` leaves that side open.
 */
export function resolveHeatmapRange(
  preset: HeatmapDatePreset,
  customStart: string,
  customEnd: string,
  today: string = todayIsoDate(),
): { startDate: string | null; endDate: string | null } {
  const daysAgo = (days: number) =>
    toIsoDate(new Date(parseIsoDate(today).getTime() - days * MS_PER_DAY))
  switch (preset) {
    case 'year':
      return { startDate: `${today.slice(0, 4)}-01-01`, endDate: today }
    case '90d':
      return { startDate: daysAgo(90), endDate: today }
    case '30d':
      return { startDate: daysAgo(30), endDate: today }
    case 'custom':
      return { startDate: customStart || null, endDate: customEnd || null }
    case 'all':
      return { startDate: null, endDate: null }
  }
}

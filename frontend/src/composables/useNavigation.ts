import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { Bike, ChartNoAxesColumn, Gauge, Map, type LucideIcon } from '@lucide/vue'
import type { LocationQueryRaw, RouteLocationNormalizedLoaded, RouteLocationRaw } from 'vue-router'

import { useAuthStore } from '@/features/auth/stores/auth'

/** A primary destination shared between desktop and phone. */
interface NavLink {
  name: string
  label: string
  icon: LucideIcon
  query?: LocationQueryRaw
}

/** Ride detail and management pages stay in the rides section. */
export function isNavActive(name: string, current: RouteLocationNormalizedLoaded['name']): boolean {
  return (
    name === current ||
    (name === 'home' &&
      typeof current === 'string' &&
      (current === 'activities' ||
        current === 'activity' ||
        current.startsWith('activity-') ||
        current === 'recap-film'))
  )
}

/** Tapping the current tab must not wipe its filters, map mode or selected ride. */
export function navTarget(link: NavLink, route: RouteLocationNormalizedLoaded): RouteLocationRaw {
  return route.name === link.name ? route.fullPath : { name: link.name, query: link.query }
}

/** Only the open state belongs in history. Queries stay private to this session. */
export function quickSearchTarget(route: RouteLocationNormalizedLoaded): RouteLocationRaw {
  return route.name === 'search'
    ? route.fullPath
    : {
        path: route.path,
        hash: route.hash,
        query: { ...route.query, quickSearch: '1' },
        state: { quickSearch: true },
      }
}

/** Provides the same four primary links to both authenticated navigation bars. */
export function useNavigation() {
  const { t } = useI18n()
  const auth = useAuthStore()

  const primaryLinks = computed<NavLink[]>(() =>
    auth.isAuthenticated
      ? [
          { name: 'home', label: t('nav.home'), icon: Bike },
          { name: 'heatmap', label: t('nav.heatmap'), icon: Map, query: { mode: 'lines3d' } },
          { name: 'summary', label: t('nav.summary'), icon: ChartNoAxesColumn },
          { name: 'training', label: t('nav.training'), icon: Gauge },
        ]
      : [],
  )

  return { primaryLinks }
}

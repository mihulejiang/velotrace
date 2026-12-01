import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { Bike, Calendar, Flame, Gauge, Search, type LucideIcon } from '@lucide/vue'

import { useAuthStore } from '@/features/auth/stores/auth'

/**
 * A single primary navigation entry, shared between the desktop top bar and
 * the mobile bottom navigation so both stay in sync from one source.
 *
 * @property name - Target route name.
 * @property label - Translated, user-facing label.
 * @property icon - Lucide icon component.
 * @property children - Optional sub-destinations; when present the entry
 *   renders as a dropdown instead of a direct link.
 */
export interface NavLink {
  name: string
  label: string
  icon: LucideIcon
  children?: NavLink[]
}

/**
 * Provides the app's primary navigation links. Centralised here so the
 * desktop navbar and the mobile bottom nav render identical destinations.
 * Ride-centred: heatmap, summary and training are top-level; the ride list is
 * reached from the home page (whose feed already shows every ride), and health
 * lives in the account menus.
 *
 * @returns The reactive `primaryLinks`, shown only to authenticated users.
 */
export function useNavigation() {
  const { t } = useI18n()
  const auth = useAuthStore()

  const primaryLinks = computed<NavLink[]>(() =>
    auth.isAuthenticated
      ? [
          { name: 'heatmap', label: t('nav.heatmap'), icon: Flame },
          { name: 'summary', label: t('nav.summary'), icon: Calendar },
          { name: 'training', label: t('nav.training'), icon: Gauge },
          { name: 'gears', label: t('nav.gear'), icon: Bike },
          { name: 'search', label: t('nav.search'), icon: Search },
        ]
      : [],
  )

  return { primaryLinks }
}

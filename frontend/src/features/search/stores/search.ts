import { defineStore } from 'pinia'
import { ref, watch } from 'vue'

import type { ActivityType } from '@/features/activities/types'
import type { GearType } from '@/features/gears/types'
import type { SearchScope } from '@/features/search/types'
import { useAuthStore } from '@/features/auth/stores/auth'
import { ALL_ACTIVITY_CATEGORIES, ALL_GEAR_TYPES } from '@/features/search/utils/filters'

/** Share the search panel's inputs within one signed-in session, without persisting queries. */
export const useSearchStore = defineStore('search', () => {
  const auth = useAuthStore()
  const scope = ref<SearchScope>('activities')
  const searchTerm = ref('')
  const activityCategory = ref<ActivityType | typeof ALL_ACTIVITY_CATEGORIES>(
    ALL_ACTIVITY_CATEGORIES,
  )
  const gearTypeFilter = ref<GearType | typeof ALL_GEAR_TYPES>(ALL_GEAR_TYPES)

  watch(
    () => [auth.sessionId, auth.isAuthenticated],
    () => {
      scope.value = 'activities'
      searchTerm.value = ''
      activityCategory.value = ALL_ACTIVITY_CATEGORIES
      gearTypeFilter.value = ALL_GEAR_TYPES
    },
    { flush: 'sync' },
  )

  return { scope, searchTerm, activityCategory, gearTypeFilter }
})

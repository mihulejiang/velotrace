<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { Bike, Search, Users as UsersIcon, Wrench, X } from '@lucide/vue'
import type { LucideIcon } from '@lucide/vue'

import type { SearchScope } from '@/features/search/types'

import ActivityResultItem from '@/features/search/components/ActivityResultItem.vue'
import GearResultItem from '@/features/search/components/GearResultItem.vue'
import UserResultItem from '@/features/search/components/UserResultItem.vue'
import TypePicker from '@/components/ui/select/TypePicker.vue'
import {
  CYCLING_ACTIVITY_TYPES,
  presentActivityType,
} from '@/features/activities/utils/activityType'
import { GEAR_TYPE_VALUES, presentGearType } from '@/features/gears/utils/gearType'
import { ALL_ACTIVITY_CATEGORIES, ALL_GEAR_TYPES } from '@/features/search/utils/filters'
import { Input } from '@/components/ui/input'
import { ListPanel } from '@/components/ui/list-panel'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useSearch } from '@/features/search/composables/useSearch'
import { isLocalApp } from '@/services/runtime'

defineProps<{ embedded?: boolean }>()
const { t } = useI18n()

// Focus after the lazy view has mounted, including when the dialog is already open.
const vSearchFocus = {
  mounted(input: HTMLInputElement) {
    input.focus({ preventScroll: true })
  },
}

const {
  scope,
  searchTerm,
  debouncedSearch,
  isSearching,
  isTyping,
  activityCategory,
  gearTypeFilter,
  minUserSearchLength,
  isPending,
  isError,
  isEmpty,
  userResults,
  activityResults,
  gearResults,
  clearSearch,
  refetchActive,
} = useSearch()

/** The scope tab options, in display order; the desktop app's single account has no users to search. */
const SCOPE_OPTIONS: ReadonlyArray<{ value: SearchScope; labelKey: string; icon: LucideIcon }> = [
  { value: 'activities' as const, labelKey: 'search.scopes.activities', icon: Bike },
  { value: 'gears' as const, labelKey: 'search.scopes.gears', icon: Wrench },
  { value: 'users' as const, labelKey: 'search.scopes.users', icon: UsersIcon },
].filter((option) => !(isLocalApp() && option.value === 'users'))

/**
 * String proxy for the Tabs primitive (its model is a plain `string`), keeping
 * the `scope` ref strongly typed as `SearchScope` for the rest of the view;
 * unknown values are ignored.
 */
const scopeModel = computed<string>({
  get: () => scope.value,
  set: (value) => {
    const match = SCOPE_OPTIONS.find((option) => option.value === value)
    if (match) {
      scope.value = match.value
    }
  },
})
</script>

<template>
  <section
    class="mx-auto flex min-h-0 w-full max-w-2xl flex-col gap-3"
    :class="{ 'py-1': !embedded }"
  >
    <h1 v-if="!embedded" class="text-page-title">{{ t('search.title') }}</h1>
    <div class="flex items-center gap-2">
      <div class="relative min-w-0 flex-1">
        <Search
          class="absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
          aria-hidden="true"
        />
        <Input
          v-search-focus
          v-model="searchTerm"
          autocomplete="off"
          type="search"
          :placeholder="t(`search.placeholders.${scope}`)"
          :aria-label="t(`search.placeholders.${scope}`)"
          class="h-11 w-full ps-9 pe-9 text-base [&::-webkit-search-cancel-button]:hidden"
        />
        <button
          v-if="searchTerm"
          type="button"
          class="absolute end-1 top-1/2 inline-flex size-9 -translate-y-1/2 items-center justify-center rounded-input text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/30"
          :aria-label="t('search.clear')"
          @click="clearSearch"
        >
          <X class="size-4" aria-hidden="true" />
        </button>
      </div>
      <TypePicker
        v-if="scope === 'activities'"
        v-model="activityCategory"
        :options="CYCLING_ACTIVITY_TYPES"
        :option-label="(code) => t(presentActivityType(code).labelKey)"
        :label="t('search.filters.activityType')"
        :all-label="t('search.filters.all')"
        :all-value="ALL_ACTIVITY_CATEGORIES"
      />
      <TypePicker
        v-else-if="scope === 'gears'"
        v-model="gearTypeFilter"
        :options="GEAR_TYPE_VALUES"
        :option-label="(code) => t(presentGearType(code).labelKey)"
        :label="t('search.filters.gearType')"
        :all-label="t('search.filters.all')"
        :all-value="ALL_GEAR_TYPES"
      />
    </div>
    <Tabs v-model="scopeModel">
      <TabsList
        class="grid w-full"
        :class="SCOPE_OPTIONS.length === 3 ? 'grid-cols-3' : 'grid-cols-2'"
        :aria-label="t('search.title')"
      >
        <TabsTrigger
          v-for="option in SCOPE_OPTIONS"
          :key="option.value"
          :value="option.value"
          class="gap-1.5 px-1"
        >
          <component :is="option.icon" class="size-4" aria-hidden="true" />
          {{ t(option.labelKey) }}
        </TabsTrigger>
      </TabsList>
    </Tabs>

    <p
      v-if="!isSearching && !isTyping"
      class="px-1 py-2 text-sm text-muted-foreground"
      role="status"
    >
      {{
        scope === 'users'
          ? t('search.idle.usersDescription', { min: minUserSearchLength })
          : t('search.idle.description')
      }}
    </p>
    <ListPanel
      v-else
      :class="{ 'min-h-0 overflow-y-auto overscroll-contain': embedded }"
      aria-live="polite"
      :is-loading="isTyping || isPending"
      :is-error="isSearching && isError"
      :is-empty="!isSearching || isEmpty"
      :show-header="false"
      :error-title="t('search.error.title')"
      :error-description="t('search.error.description')"
      :retry-label="t('search.error.retry')"
      :paginated="false"
      @retry="refetchActive"
    >
      <template #loading>
        <div class="divide-y divide-border" aria-busy="true">
          <div v-for="n in 3" :key="n" class="flex items-center gap-3 px-4 py-3">
            <Skeleton class="size-10 shrink-0 rounded-full" />
            <div class="flex-1 space-y-2">
              <Skeleton class="h-4 w-1/3" />
              <Skeleton class="h-3 w-1/5" />
            </div>
          </div>
        </div>
      </template>

      <template #empty>
        <div class="flex flex-col gap-1 p-4 text-sm" role="status">
          <p class="font-medium">{{ t('search.empty.title') }}</p>
          <p class="wrap-anywhere text-muted-foreground">
            {{ t('search.empty.description', { term: debouncedSearch }) }}
          </p>
        </div>
      </template>

      <ul class="divide-y divide-border">
        <template v-if="scope === 'users'">
          <li v-for="user in userResults" :key="user.id">
            <UserResultItem :user="user" />
          </li>
        </template>
        <template v-else-if="scope === 'activities'">
          <li v-for="activity in activityResults" :key="activity.id">
            <ActivityResultItem :activity="activity" />
          </li>
        </template>
        <template v-else>
          <li v-for="gear in gearResults" :key="gear.id">
            <GearResultItem :gear="gear" />
          </li>
        </template>
      </ul>
    </ListPanel>
  </section>
</template>

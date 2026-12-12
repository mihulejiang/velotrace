<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { ArrowDown, ArrowUp } from '@lucide/vue'

import { Button } from '@/components/ui/button'
import TypePicker from '@/components/ui/select/TypePicker.vue'
import type { ActivitySortBy, ActivitySortOrder } from '@/features/activities/services/activities'
import type { ActivitySortOption } from '@/features/activities/utils/activitySortOptions'

const props = defineProps<{ options: readonly ActivitySortOption[] }>()
const sortBy = defineModel<ActivitySortBy>('sortBy', { required: true })
const order = defineModel<ActivitySortOrder>('order', { required: true })
const { t } = useI18n()
const labels = computed(
  () => new Map(props.options.map(({ value, labelKey }) => [value, t(labelKey)])),
)
</script>

<template>
  <div class="flex min-w-0 items-center gap-1.5 sm:gap-2">
    <div class="w-26 min-w-0 sm:w-36">
      <TypePicker
        v-model="sortBy"
        field
        :label="t('activities.list.sort.label')"
        :options="[...labels.keys()]"
        :option-label="(value) => labels.get(value) ?? value"
      />
    </div>
    <Button
      variant="outline"
      size="icon-lg"
      :aria-label="
        order === 'desc'
          ? t('activities.list.sort.descending')
          : t('activities.list.sort.ascending')
      "
      @click="order = order === 'desc' ? 'asc' : 'desc'"
    >
      <ArrowDown v-if="order === 'desc'" class="size-4" aria-hidden="true" />
      <ArrowUp v-else class="size-4" aria-hidden="true" />
    </Button>
  </div>
</template>

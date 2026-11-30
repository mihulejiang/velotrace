<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'

import type { ActivityType } from '@/features/activities/types'

import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { Label } from '@/components/ui/label'
import { Select } from '@/components/ui/select'
import { useInvalidatingMutation } from '@/composables/useInvalidatingMutation'
import { useToasts } from '@/composables/useToasts'
import { queryKeys } from '@/services/queryKeys'
import { updateActivitiesType } from '@/features/activities/services/activities'
import {
  ACTIVITY_TYPE_LABEL_KEYS,
  presentActivityType,
  sortActivityTypesByLabel,
} from '@/features/activities/utils/activityType'

const props = defineProps<{
  /** The activities picked on the list. */
  selectedIds: string[]
  /** Whether every activity on the page is picked. */
  allOnPage: boolean
}>()

const emit = defineEmits<{
  /** Pick or clear every activity on the page. */
  toggleAll: []
  /** Leave the picking mode. */
  close: []
}>()

const { t, locale } = useI18n()
const toasts = useToasts()

const typeOptions = computed(() =>
  sortActivityTypesByLabel(
    Object.keys(ACTIVITY_TYPE_LABEL_KEYS) as ActivityType[],
    t,
    locale.value,
  ).map((value) => ({ value, labelKey: presentActivityType(value).labelKey })),
)
const activityType = ref<ActivityType>('ride')
const confirmOpen = ref(false)

const mutation = useInvalidatingMutation<void, { ids: string[]; type: ActivityType }>({
  mutationKey: queryKeys.activities.all(),
  mutationFn: ({ ids, type }) => updateActivitiesType(ids, type),
})

async function apply(): Promise<void> {
  const count = props.selectedIds.length
  try {
    await mutation.mutateAsync({ ids: [...props.selectedIds], type: activityType.value })
    confirmOpen.value = false
    toasts.success(t('activities.bulkType.success', { n: count }, count))
    emit('close')
  } catch {
    toasts.error(t('activities.bulkType.error'))
  }
}
</script>

<template>
  <div
    class="flex flex-wrap items-center gap-2 border-b border-border bg-muted/40 px-4 py-2"
    role="region"
    :aria-label="t('activities.bulkType.title')"
  >
    <p class="text-meta font-medium text-foreground">
      {{ t('activities.bulkType.selected', { n: selectedIds.length }, selectedIds.length) }}
    </p>
    <Button variant="ghost" size="sm" @click="emit('toggleAll')">
      {{ allOnPage ? t('activities.bulkType.clearPage') : t('activities.bulkType.selectPage') }}
    </Button>
    <div class="ms-auto flex flex-wrap items-center gap-2">
      <Label for="bulk-activity-type" class="text-hint">{{ t('activities.bulkType.to') }}</Label>
      <Select
        id="bulk-activity-type"
        v-model="activityType"
        class="w-auto"
        :disabled="mutation.isPending.value"
      >
        <option v-for="opt in typeOptions" :key="opt.value" :value="opt.value">
          {{ t(opt.labelKey) }}
        </option>
      </Select>
      <Button
        size="sm"
        :disabled="selectedIds.length === 0 || mutation.isPending.value"
        @click="confirmOpen = true"
      >
        {{ t('activities.bulkType.apply') }}
      </Button>
      <Button
        variant="outline"
        size="sm"
        :disabled="mutation.isPending.value"
        @click="emit('close')"
      >
        {{ t('activities.bulkType.cancel') }}
      </Button>
    </div>
  </div>

  <ConfirmDialog
    v-model:open="confirmOpen"
    :title="t('activities.bulkType.confirmTitle')"
    :description="
      t(
        'activities.bulkType.confirmBody',
        {
          n: selectedIds.length,
          type: t(presentActivityType(activityType).labelKey),
        },
        selectedIds.length,
      )
    "
    :confirm-label="t('activities.bulkType.apply')"
    :cancel-label="t('activities.bulkType.cancel')"
    :close-label="t('activities.actions.close')"
    :pending="mutation.isPending.value"
    confirm-variant="default"
    @confirm="apply"
  />
</template>

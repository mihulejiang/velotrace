<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

import type { Activity } from '@/features/activities/types'

import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { useToasts } from '@/composables/useToasts'
import { useEditActivityMutation } from '@/features/activities/composables/useActivityDetail'
import { hasHiddenFields, isActivityOwner } from '@/features/activities/utils/privacy'
import { isStaleWrite } from '@/services/ifMatch'

const props = defineProps<{
  activity: Activity
  /** The viewer's user id, or `null` when unauthenticated. */
  currentUserId: string | null
}>()

const { t } = useI18n()

const isOwner = computed(() => isActivityOwner(props.activity, props.currentUserId))
const showHidden = computed(() => isOwner.value && props.activity.isHidden)
const showPrivacy = computed(() => isOwner.value && hasHiddenFields(props.activity))
const edit = useEditActivityMutation()
const toasts = useToasts()

async function restore(): Promise<void> {
  if (!showHidden.value || edit.isPending.value) return
  const { id, version } = props.activity
  try {
    await edit.mutateAsync({ id, version, restore: true })
    toasts.success(t('activities.alerts.restored'))
  } catch (error) {
    toasts.error(t(isStaleWrite(error) ? 'activities.edit.staleError' : 'activities.edit.error'))
  }
}
</script>

<template>
  <div v-if="showHidden || showPrivacy" class="flex flex-col gap-2">
    <Alert v-if="showHidden" kind="warning">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <span>{{ t('activities.alerts.hidden') }}</span>
        <Button size="sm" variant="outline" :disabled="edit.isPending.value" @click="restore">
          {{ t('activities.alerts.restore') }}
        </Button>
      </div>
    </Alert>
    <Alert v-if="showPrivacy" kind="info">{{ t('activities.alerts.privacy') }}</Alert>
  </div>
</template>

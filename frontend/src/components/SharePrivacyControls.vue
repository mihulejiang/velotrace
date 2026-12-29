<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { ShieldCheck, ChevronDown } from '@lucide/vue'
import { Select } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { SHARE_FIELDS, type SharePrivacy } from '@/composables/useShareRide'
import { SHARE_RADII } from '@/features/activities/utils/sharePrivacy'

const props = defineProps<{
  privacy: SharePrivacy
  isSegment: boolean
  invalidRange: boolean
  disabled?: boolean
}>()
const { t } = useI18n()
const state = computed(() => props.privacy)
type Field = (typeof SHARE_FIELDS)[number]
function protectedPlace(field: Field) {
  return field === 'hideLocation' && state.value.radius > 0
}
const hidden = computed(() => SHARE_FIELDS.filter((k) => state.value[k] || protectedPlace(k)))
const radiusText = (m: number) =>
  m ? (m === 1000 ? '1 km' : m + ' m') : t('settings.profile.privacy.noMask')
</script>
<template>
  <div class="min-w-0 space-y-2">
    <p v-if="invalidRange" class="text-body text-destructive" role="alert">
      {{ t('home.creation.invalid') }}
    </p>
    <details class="group/privacy rounded-input border border-border bg-card text-start">
      <summary
        class="flex min-h-11 cursor-pointer list-none items-center gap-2 px-3 text-body font-medium [&::-webkit-details-marker]:hidden"
      >
        <ShieldCheck aria-hidden="true" class="size-4 shrink-0 text-primary" />
        <span class="flex-1"
          >{{ t('home.creation.privacy')
          }}<span v-if="isSegment" class="text-hint">
            · {{ t('home.creation.segment') }}</span
          ></span
        >
        <span v-if="state.radius" class="text-hint tabular-nums">{{
          radiusText(state.radius)
        }}</span>
        <span v-if="hidden.length" class="text-hint">{{
          t('home.creation.hidden', { n: hidden.length })
        }}</span>
        <ChevronDown class="size-4 shrink-0 group-open/privacy:rotate-180" aria-hidden="true" />
      </summary>
      <div class="space-y-2 border-t border-border p-3">
        <label class="flex items-center justify-between gap-2 text-body"
          >{{ t('home.creation.radius') }}
          <Select v-model="state.radius" :disabled="disabled" class="w-auto">
            <option
              v-for="m in SHARE_RADII"
              :key="m"
              :value="m"
              :disabled="m < state.minimum.radius"
            >
              {{ radiusText(m) }}
            </option>
          </Select>
        </label>
        <p v-if="state.radius" class="text-hint">{{ t('home.creation.maskNote') }}</p>
        <p class="text-hint">{{ t('home.creation.hideNote') }}</p>
        <div class="grid grid-cols-[repeat(auto-fit,minmax(min(100%,7.5rem),1fr))] gap-x-2">
          <Switch
            v-for="key in SHARE_FIELDS"
            :key="key"
            :data-hide="key"
            class="min-h-11 gap-2"
            :model-value="state[key] || protectedPlace(key)"
            :disabled="disabled || state.minimum[key] || protectedPlace(key)"
            @update:model-value="state[key] = $event"
          >
            {{
              key === 'hideLocation'
                ? t('home.creation.place')
                : t(`settings.profile.privacy.${key}`)
            }}
          </Switch>
        </div>
      </div>
    </details>
    <p v-if="state.minimum.radiusUnavailable" class="text-hint" role="status">
      {{ t('home.creation.radiusUnavailable', { radius: radiusText(state.minimum.radius) }) }}
    </p>
    <p v-else-if="state.memoryOnly" class="text-hint" role="status">
      {{ t('home.creation.privacyMemory') }}
    </p>
  </div>
</template>

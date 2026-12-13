<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'

import { Segmented } from '@/components/ui/segmented'
import { parseIsoDateQuery, useRouteQueryReplacement } from '@/composables/useRouteQuery'
import { parseIsoDate, toIsoDate } from '@/utils/datetime'
import { useDisplayUnits } from '@/features/activities/composables/useActivityDetail'
import PersonalRecordsCard from '@/features/training/components/PersonalRecordsCard.vue'
import PowerCurveCard from '@/features/training/components/PowerCurveCard.vue'
import TrainingLoadCard from '@/features/training/components/TrainingLoadCard.vue'

const { t } = useI18n()
const units = useDisplayUnits()
const { query } = useRoute()
const windowDays = ref<'90' | '180' | '365'>(
  query.window === '180' || query.window === '365' ? query.window : '90',
)
const day = parseIsoDateQuery(query.day)
const selectedDay = ref(day && toIsoDate(parseIsoDate(day)) === day ? day : '')
useRouteQueryReplacement(
  computed(() => ({
    ...(selectedDay.value && { day: selectedDay.value }),
    ...(windowDays.value !== '90' && { window: windowDays.value }),
  })),
)
const windowOptions = computed(() => [
  { value: '90' as const, label: t('training.window.days90') },
  { value: '180' as const, label: t('training.window.days180') },
  { value: '365' as const, label: t('training.window.year') },
])
</script>

<template>
  <section class="flex min-w-0 flex-col gap-4">
    <header class="flex flex-wrap items-center justify-between gap-2">
      <h1 class="text-page-title">{{ t('training.title') }}</h1>
      <Segmented
        v-model="windowDays"
        :options="windowOptions"
        :label="t('training.load.window')"
        size="sm"
        class="ms-auto"
      />
    </header>
    <TrainingLoadCard v-model:day="selectedDay" :window-days="Number(windowDays)" />
    <PersonalRecordsCard :units="units" />
    <PowerCurveCard />
  </section>
</template>

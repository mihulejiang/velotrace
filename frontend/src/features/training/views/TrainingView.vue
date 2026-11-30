<script setup lang="ts">
import { useI18n } from 'vue-i18n'

import { useDisplayUnits } from '@/features/activities/composables/useActivityDetail'
import PersonalRecordsCard from '@/features/training/components/PersonalRecordsCard.vue'
import PowerCurveCard from '@/features/training/components/PowerCurveCard.vue'
import TrainingLoadCard from '@/features/training/components/TrainingLoadCard.vue'

const { t } = useI18n()
const units = useDisplayUnits()
</script>

<template>
  <section class="flex flex-col gap-3">
    <div class="glass flex flex-wrap items-baseline gap-x-3 gap-y-1 rounded-2xl px-3 py-2">
      <h1 class="text-item-title font-semibold">{{ t('training.title') }}</h1>
      <p class="text-hint">{{ t('training.subtitle') }}</p>
    </div>
    <TrainingLoadCard />
    <PersonalRecordsCard :units="units" />
    <PowerCurveCard />
  </section>
</template>

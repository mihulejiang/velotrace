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
    <header class="flex flex-col gap-1">
      <h1 class="text-page-title">{{ t('training.title') }}</h1>
      <p class="text-body">{{ t('training.subtitle') }}</p>
    </header>
    <TrainingLoadCard />
    <PersonalRecordsCard :units="units" />
    <PowerCurveCard />
  </section>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'

import { isLocalMobileMode } from '@/services/runtime'
import BulkImportCard from '@/features/import/components/BulkImportCard.vue'
import StravaImportCard from '@/features/import/components/StravaImportCard.vue'

const { t } = useI18n()
</script>

<template>
  <div class="flex flex-col gap-3">
    <div class="flex flex-col gap-1">
      <h1 class="text-page-title">{{ t('settings.import.title') }}</h1>
    </div>

    <StravaImportCard />
    <BulkImportCard v-if="!isLocalMobileMode()" />
  </div>
</template>

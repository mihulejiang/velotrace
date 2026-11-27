<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { ArrowUpRight } from '@lucide/vue'

import { useAppConfig, useFeatureFlags } from '@/features/config/composables/useAppConfig'
import { APP_VERSION } from '@/constants/appVersion'
import { INTEGRATION_LOGOS } from '@/constants/integrationLogos'

const { t } = useI18n()
const { config } = useAppConfig()
const { isEnabled } = useFeatureFlags()

const REPOSITORY_URL = 'https://github.com/endurain-project/endurain'

const TRADEMARK_POLICY_URL = `${REPOSITORY_URL}/blob/master/TRADEMARK.md`

const startYear = 2026
const yearRange = computed(() => {
  const current = new Date().getFullYear()
  return current <= startYear ? `${startYear}` : `${startYear} - ${current}`
})

const upstreamLinks = computed(() => [
  { key: 'upstreamSource', label: t('footer.upstreamSource'), href: REPOSITORY_URL },
  { key: 'trademarkPolicy', label: t('footer.trademarkPolicy'), href: TRADEMARK_POLICY_URL },
])

const linkClass = 'inline-flex min-h-8 items-center gap-1 hover:text-foreground'
</script>

<template>
  <!-- One compact row: brand, version and the attribution TRADEMARK.md asks forks to keep. -->
  <footer class="lg:border-t lg:border-border lg:bg-card">
    <div
      class="mx-auto flex w-full max-w-app flex-col gap-2 px-3 py-3 lg:px-4 2xl:px-6 text-hint text-muted-foreground lg:flex-row lg:items-center lg:justify-between lg:gap-4"
    >
      <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span class="font-medium text-foreground"
          >© {{ yearRange }} {{ config.branding.appName }}</span
        >
        <span class="tabular-nums">{{ APP_VERSION }}</span>
        <span>{{ t('footer.trademarkNotice') }}</span>
      </div>

      <div class="flex flex-wrap items-center gap-x-3 gap-y-1 lg:shrink-0 lg:flex-nowrap">
        <nav :aria-label="t('footer.upstream')" class="flex items-center gap-3">
          <a
            v-for="link in upstreamLinks"
            :key="link.key"
            :class="linkClass"
            :href="link.href"
            target="_blank"
            rel="noopener noreferrer"
          >
            {{ link.label }}
            <ArrowUpRight class="size-3" aria-hidden="true" />
            <span class="sr-only">({{ t('footer.externalLink') }})</span>
          </a>
        </nav>
        <template v-if="isEnabled('strava') || isEnabled('garmin')">
          <img
            v-if="isEnabled('strava')"
            :src="INTEGRATION_LOGOS.strava"
            :alt="t('footer.compatibleStrava')"
            height="20"
            class="h-5 w-auto"
          />
          <img
            v-if="isEnabled('garmin')"
            :src="INTEGRATION_LOGOS.garmin"
            :alt="t('footer.worksGarmin')"
            height="20"
            class="h-5 w-auto"
          />
        </template>
      </div>
    </div>
  </footer>
</template>

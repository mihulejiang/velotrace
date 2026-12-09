<script setup lang="ts">
import { computed } from 'vue'
import { RouterLink } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { Calendar, Flame, Gauge, House, Menu, type LucideIcon } from '@lucide/vue'

import { useAuthStore } from '@/features/auth/stores/auth'

interface BottomNavLink {
  name: string
  label: string
  icon: LucideIcon
}

const { t } = useI18n()
const auth = useAuthStore()

/**
 * Destinations of the mobile bottom bar: the ride-centred pages plus Menu,
 * which reaches the ride list, gear, health and settings.
 */
const links = computed<BottomNavLink[]>(() => [
  { name: 'home', label: t('nav.home'), icon: House },
  { name: 'heatmap', label: t('nav.heatmap'), icon: Flame },
  { name: 'summary', label: t('nav.summary'), icon: Calendar },
  { name: 'training', label: t('nav.training'), icon: Gauge },
  { name: 'menu', label: t('nav.menu'), icon: Menu },
])
</script>

<template>
  <!--
    Mobile primary navigation: a sticky bar pinned to the bottom on small
    screens (Home, Heatmap, Summary, Training, Menu), hidden from `lg` up where
    the top navbar takes over. Authenticated only.
  -->
  <nav
    v-if="auth.isAuthenticated"
    class="sticky bottom-0 z-40 flex items-stretch justify-around border-t border-border bg-background/75 pb-safe backdrop-blur-md backdrop-saturate-150 lg:hidden"
    :aria-label="t('nav.primary')"
  >
    <!-- One colour class at a time: a static muted class would outrank active-class in the CSS. -->
    <RouterLink
      v-for="link in links"
      :key="link.name"
      v-slot="{ href, navigate, isActive }"
      :to="{ name: link.name }"
      custom
    >
      <a
        :href="href"
        :aria-current="isActive ? 'page' : undefined"
        class="flex flex-1 flex-col items-center gap-1 px-1 py-2 text-micro hover:text-foreground"
        :class="isActive ? 'text-foreground' : 'text-muted-foreground'"
        @click="navigate"
      >
        <component :is="link.icon" class="size-5" />
        <span class="truncate">{{ link.label }}</span>
      </a>
    </RouterLink>
  </nav>
</template>

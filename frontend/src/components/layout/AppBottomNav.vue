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

/*
 * Tabs switch on touch release, like a native tab bar, instead of waiting for
 * the synthesized click: WebKit withholds that click when the page is changing
 * under the finger (a count-up or a map loading tiles) and treats the tap as a
 * hover, so a tab could need a second tap. Mouse and keyboard keep the click.
 */
const TAP_SLOP_PX = 10
let touchStart: { id: number; x: number; y: number } | null = null
let touchNavigatedAt = 0

function onPointerDown(event: PointerEvent): void {
  touchStart =
    event.pointerType === 'mouse'
      ? null
      : { id: event.pointerId, x: event.clientX, y: event.clientY }
}

function onPointerUp(event: PointerEvent, navigate: () => Promise<unknown>): void {
  const start = touchStart
  touchStart = null
  if (!start || start.id !== event.pointerId) return
  if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > TAP_SLOP_PX) return
  touchNavigatedAt = performance.now()
  void navigate()
}

function onClick(event: MouseEvent, navigate: (e?: MouseEvent) => Promise<unknown>): void {
  // The touch release already switched tabs; drop the click that may follow it.
  if (performance.now() - touchNavigatedAt < 800) {
    event.preventDefault()
    return
  }
  void navigate(event)
}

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
    Mobile primary navigation: a floating glass capsule over the bottom of the
    screen on small screens (Home, Heatmap, Summary, Training, Menu), hidden
    from `lg` up where the top navbar takes over. Authenticated only.
  -->
  <div
    v-if="auth.isAuthenticated"
    class="pointer-events-none fixed inset-x-0 bottom-0 z-40 flex justify-center px-4 pb-[calc(env(safe-area-inset-bottom)+0.5rem)] lg:hidden"
  >
    <nav
      class="glass pointer-events-auto flex w-full max-w-md items-stretch gap-0.5 rounded-full p-1.5"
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
          class="flex min-w-0 flex-1 touch-manipulation flex-col items-center gap-0.5 rounded-full px-1 py-1.5 text-micro transition-[color,background-color,scale] select-none active:scale-95"
          :class="isActive ? 'bg-foreground/10 text-primary' : 'text-muted-foreground'"
          @pointerdown="onPointerDown"
          @pointerup="onPointerUp($event, navigate)"
          @pointercancel="touchStart = null"
          @click="onClick($event, navigate)"
        >
          <component :is="link.icon" class="size-5" :stroke-width="1.75" />
          <span class="truncate">{{ link.label }}</span>
        </a>
      </RouterLink>
    </nav>
  </div>
</template>

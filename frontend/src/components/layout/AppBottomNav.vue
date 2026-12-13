<script setup lang="ts">
import { computed } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { Menu, Search } from '@lucide/vue'

import {
  isNavActive,
  navTarget,
  quickSearchTarget,
  useNavigation,
} from '@/composables/useNavigation'

const { t } = useI18n()
const route = useRoute()
const { primaryLinks } = useNavigation()

/*
 * Tabs switch on touch release, like a native tab bar, instead of waiting for
 * the synthesized click: WebKit withholds that click when the page is changing
 * under the finger (a count-up or a map loading tiles) and treats the tap as a
 * hover, so a tab could need a second tap. Mouse and keyboard keep the click.
 */
const TAP_SLOP_PX = 10
let touchStart: { id: number; x: number; y: number } | null = null
let touchNavigatedAt = -Infinity

function onPointerDown(event: PointerEvent): void {
  touchNavigatedAt = -Infinity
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
  if (event.detail !== 0 && performance.now() - touchNavigatedAt < 800) {
    event.preventDefault()
    return
  }
  void navigate(event)
}

const links = computed(() => [
  ...primaryLinks.value,
  { name: 'menu', label: t('nav.menu'), icon: Menu },
])
</script>

<template>
  <div
    v-if="primaryLinks.length"
    class="pointer-events-none fixed inset-x-0 bottom-0 z-40 flex items-center justify-center gap-2 px-2 pb-[calc(env(safe-area-inset-bottom)+0.5rem)] max-[360px]:gap-1 max-[360px]:px-1.5 lg:hidden"
  >
    <nav
      class="glass pointer-events-auto flex min-w-0 max-w-md flex-1 items-stretch gap-0.5 rounded-full p-1.5 max-[360px]:gap-1 max-[360px]:px-1"
      :aria-label="t('nav.primary')"
    >
      <!-- One colour class at a time: a static muted class would outrank active-class in the CSS. -->
      <RouterLink
        v-for="link in links"
        :key="link.name"
        v-slot="{ href, navigate }"
        :to="navTarget(link, route)"
        custom
      >
        <a
          :href="href"
          :aria-current="isNavActive(link.name, route.name) ? 'page' : undefined"
          class="flex min-w-0 flex-1 touch-manipulation flex-col items-center gap-0.5 rounded-full px-1 py-1.5 text-micro transition-[color,background-color,scale] select-none active:scale-95 max-[360px]:min-w-11 max-[360px]:flex-auto max-[360px]:px-0"
          :class="
            isNavActive(link.name, route.name)
              ? 'bg-foreground/10 text-primary'
              : 'text-muted-foreground'
          "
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
    <RouterLink
      :to="quickSearchTarget(route)"
      :aria-label="t('nav.search')"
      class="glass pointer-events-auto flex size-12 shrink-0 touch-manipulation items-center justify-center rounded-full transition-transform active:scale-95 max-[360px]:size-11"
    >
      <Search class="size-5" aria-hidden="true" />
    </RouterLink>
  </div>
</template>

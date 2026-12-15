<script lang="ts">
import { hasOpenModalOverlay, registerBackHandler } from '@/lib/nativeBack'

const openSheets: Array<() => void> = []
const overlayEscapes = new WeakSet<KeyboardEvent>()

// Reka can change data-state synchronously before the key reaches the bubble listener.
function captureEscape(event: KeyboardEvent): void {
  if (event.key === 'Escape' && hasOpenModalOverlay()) overlayEscapes.add(event)
}

function dismissTopSheet(event: KeyboardEvent): void {
  if (event.key === 'Escape' && !event.defaultPrevented && !overlayEscapes.has(event)) {
    openSheets[openSheets.length - 1]?.()
  }
}
</script>

<script setup lang="ts">
import { watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { X } from '@lucide/vue'
import { kSheet } from 'konsta/vue'

/**
 * Phone bottom sheet: Konsta's iOS sheet (slide-up motion, dimmed backdrop),
 * painted with the app's own popover colours instead of Konsta's iOS grays.
 */
defineProps<{ title: string }>()
const open = defineModel<boolean>('open', { required: true })
const { t } = useI18n()

watch(
  open,
  (value, _, onCleanup) => {
    if (!value) return
    if (!openSheets.length) {
      document.addEventListener('keydown', captureEscape, true)
      document.addEventListener('keydown', dismissTopSheet)
    }
    const close = () => {
      open.value = false
    }
    openSheets.push(close)
    const unregisterBack = registerBackHandler(() => {
      close()
      return true
    })
    onCleanup(() => {
      unregisterBack()
      openSheets.splice(openSheets.indexOf(close), 1)
      if (!openSheets.length) {
        document.removeEventListener('keydown', captureEscape, true)
        document.removeEventListener('keydown', dismissTopSheet)
      }
    })
  },
  { immediate: true },
)
</script>

<template>
  <!-- Teleported so the sheet and its backdrop stack above the floating bottom nav. -->
  <Teleport to="body">
    <kSheet
      :opened="open"
      :colors="{ bgIos: 'bg-popover text-popover-foreground' }"
      class="pb-[calc(env(safe-area-inset-bottom)+0.75rem)]"
      role="dialog"
      aria-modal="true"
      :aria-label="title"
      @backdropclick="open = false"
    >
      <div class="mx-auto mt-2 h-1 w-9 rounded-full bg-foreground/20" aria-hidden="true" />
      <div class="flex items-center justify-between gap-3 px-4 pt-2 pb-1">
        <h2 class="text-section-heading">{{ title }}</h2>
        <button
          type="button"
          class="inline-flex size-8 items-center justify-center rounded-full bg-foreground/8 text-muted-foreground"
          :aria-label="t('app.close')"
          @click="open = false"
        >
          <X class="size-4" aria-hidden="true" />
        </button>
      </div>
      <slot />
    </kSheet>
  </Teleport>
</template>

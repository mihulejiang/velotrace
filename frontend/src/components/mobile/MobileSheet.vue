<script setup lang="ts">
import { onBeforeUnmount, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { X } from '@lucide/vue'
import { kSheet } from 'konsta/vue'

import { registerBackHandler } from '@/lib/nativeBack'

/**
 * Phone bottom sheet: Konsta's iOS sheet (slide-up motion, dimmed backdrop),
 * painted with the app's own popover colours instead of Konsta's iOS grays.
 */
defineProps<{ title: string }>()
const open = defineModel<boolean>('open', { required: true })
const { t } = useI18n()

let unregisterBack: (() => void) | null = null

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') open.value = false
}

function clearDismissListeners(): void {
  document.removeEventListener('keydown', onKeydown)
  unregisterBack?.()
  unregisterBack = null
}

watch(
  open,
  (value) => {
    clearDismissListeners()
    if (value) {
      document.addEventListener('keydown', onKeydown)
      unregisterBack = registerBackHandler(() => {
        open.value = false
        return true
      })
    }
  },
  { immediate: true },
)
onBeforeUnmount(clearDismissListeners)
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

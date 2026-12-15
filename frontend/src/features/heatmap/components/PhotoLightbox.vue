<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import { AnimatePresence, motion } from 'motion-v'
import { Bike, ChevronLeft, ChevronRight, Trash2, X } from '@lucide/vue'

import { resolveImageSource } from '@/components/ui/image/imageSource'

import type { FootprintPhoto } from '../types'

const props = defineProps<{
  photos: readonly FootprintPhoto[]
  /** Index of the photo to show; `null` closes the viewer. */
  index: number | null
  /** Whether a delete is in progress. */
  deleting?: boolean
}>()
const emit = defineEmits<{
  'update:index': [value: number | null]
  delete: [photo: FootprintPhoto]
}>()

const { t, locale } = useI18n()
const confirming = ref(false)

const current = computed(() => (props.index === null ? null : (props.photos[props.index] ?? null)))

// A new photo in view (stepped to, or the next one after a delete) never inherits a pending delete confirmation.
watch(
  () => current.value?.id,
  () => {
    confirming.value = false
  },
)

function step(delta: number): void {
  if (props.index === null || props.photos.length < 2) return
  const n = props.photos.length
  emit('update:index', (props.index + delta + n) % n)
}

function close(): void {
  emit('update:index', null)
}

function onKey(event: KeyboardEvent): void {
  if (props.index === null) return
  if (event.key === 'Escape') {
    event.preventDefault()
    close()
  } else if (event.key === 'ArrowLeft') step(-1)
  else if (event.key === 'ArrowRight') step(1)
}

onMounted(() => window.addEventListener('keydown', onKey))
onBeforeUnmount(() => window.removeEventListener('keydown', onKey))

/** Capture time as the camera showed it (wall clock), falling back to the UTC instant in this browser's zone. */
const takenLabel = computed(() => {
  const p = current.value
  if (!p) return ''
  const fmt = new Intl.DateTimeFormat(locale.value, { dateStyle: 'medium', timeStyle: 'short' })
  if (p.takenLocal) return fmt.format(new Date(p.takenLocal))
  if (p.takenAt) return fmt.format(new Date(p.takenAt))
  return t('activities.heatmap.photos.noTime')
})

function onDelete(): void {
  if (!current.value) return
  if (!confirming.value) {
    confirming.value = true
    return
  }
  emit('delete', current.value)
}
</script>

<template>
  <Teleport to="body">
    <AnimatePresence>
      <motion.div
        v-if="current"
        key="photo-lightbox"
        :initial="{ opacity: 0 }"
        :animate="{ opacity: 1 }"
        :exit="{ opacity: 0 }"
        :transition="{ duration: 0.2 }"
        class="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 p-3 backdrop-blur-md sm:p-6"
        role="dialog"
        aria-modal="true"
        @click.self="close"
      >
        <AnimatePresence mode="wait">
          <motion.figure
            :key="current.id"
            :initial="{ opacity: 0, scale: 0.96 }"
            :animate="{ opacity: 1, scale: 1 }"
            :exit="{ opacity: 0, scale: 0.98 }"
            :transition="{ type: 'spring', bounce: 0.18, duration: 0.4 }"
            class="glass flex max-h-full w-full max-w-4xl flex-col overflow-hidden rounded-2xl"
          >
            <img
              :src="resolveImageSource(current.url)"
              :alt="current.activityName ?? takenLabel"
              class="max-h-[72svh] w-full bg-black/40 object-contain"
            />
            <figcaption class="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5">
              <div class="min-w-0 flex-1">
                <p class="text-meta font-medium tabular-nums">{{ takenLabel }}</p>
                <RouterLink
                  v-if="current.activityId"
                  :to="{ name: 'activity', params: { id: current.activityId } }"
                  class="inline-flex max-w-full items-center gap-1 text-hint text-primary hover:underline"
                >
                  <Bike class="size-3.5 shrink-0" aria-hidden="true" />
                  <span class="truncate">{{
                    current.activityName ?? t('activities.heatmap.photos.openRide')
                  }}</span>
                </RouterLink>
              </div>
              <span v-if="photos.length > 1" class="text-hint tabular-nums">
                {{ (index ?? 0) + 1 }} / {{ photos.length }}
              </span>
              <button
                type="button"
                class="inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-xs font-medium transition-colors"
                :class="
                  confirming
                    ? 'bg-destructive text-destructive-foreground'
                    : 'text-muted-foreground hover:bg-foreground/5 hover:text-foreground'
                "
                :disabled="deleting"
                @click="onDelete"
              >
                <Trash2 class="size-3.5" aria-hidden="true" />
                {{
                  confirming
                    ? t('activities.heatmap.photos.confirmDelete')
                    : t('activities.heatmap.photos.delete')
                }}
              </button>
            </figcaption>
          </motion.figure>
        </AnimatePresence>

        <button
          type="button"
          class="glass glass-liquid absolute top-3 right-3 inline-flex size-10 items-center justify-center rounded-full"
          :aria-label="t('activities.heatmap.photos.close')"
          @click="close"
        >
          <X class="size-5" aria-hidden="true" />
        </button>
        <template v-if="photos.length > 1">
          <button
            type="button"
            class="glass glass-liquid absolute top-1/2 left-3 inline-flex size-10 -translate-y-1/2 items-center justify-center rounded-full"
            :aria-label="t('activities.heatmap.photos.prev')"
            @click="step(-1)"
          >
            <ChevronLeft class="size-5" aria-hidden="true" />
          </button>
          <button
            type="button"
            class="glass glass-liquid absolute top-1/2 right-3 inline-flex size-10 -translate-y-1/2 items-center justify-center rounded-full"
            :aria-label="t('activities.heatmap.photos.next')"
            @click="step(1)"
          >
            <ChevronRight class="size-5" aria-hidden="true" />
          </button>
        </template>
      </motion.div>
    </AnimatePresence>
  </Teleport>
</template>

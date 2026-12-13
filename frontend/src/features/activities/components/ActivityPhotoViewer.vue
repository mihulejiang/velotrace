<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { ChevronLeft, ChevronRight, LoaderCircle, RefreshCw, Trash2, X } from '@lucide/vue'

import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Image } from '@/components/ui/image'
import type { ActivityMedia } from '../types'

const props = defineProps<{
  photos: readonly ActivityMedia[]
  index: number
  canDelete: boolean
}>()
const emit = defineEmits<{
  'update:index': [value: number]
  close: []
  delete: [item: ActivityMedia]
}>()

const { t } = useI18n()
const open = ref(true)
const opener = document.activeElement
const imageState = reactive(new Map<string, 'ready' | 'failed'>())
const current = computed(() => props.photos[props.index])
// Keep the two neighbours decoded for an immediate swipe, even in a long album.
const slides = computed(() => {
  const first = Math.max(0, props.index - 1)
  return props.photos.slice(first, props.index + 2).map((photo, i) => ({
    photo,
    offset: first + i - props.index,
  }))
})

function restoreFocus() {
  if (opener instanceof HTMLElement) opener.focus({ preventScroll: true })
  emit('close')
}

function step(delta: number) {
  const next = props.index + delta
  if (next >= 0 && next < props.photos.length) emit('update:index', next)
}

let start: Touch | undefined
let axis: 'page' | 'dismiss' | undefined
const drag = ref(0)
const pull = ref(0)
function resetSwipe() {
  start = undefined
  axis = undefined
  drag.value = 0
  pull.value = 0
}
function beginSwipe(event: TouchEvent) {
  resetSwipe()
  if (event.touches.length === 1 && (window.visualViewport?.scale ?? 1) <= 1)
    start = event.touches[0]
}
function moveSwipe(event: TouchEvent) {
  if (event.touches.length !== 1) return resetSwipe()
  trackSwipe(event.touches[0]!)
}
function trackSwipe(finger: Touch) {
  if (!start) return
  const x = finger.clientX - start.clientX
  const y = finger.clientY - start.clientY
  if (!axis) {
    if (Math.max(Math.abs(x), Math.abs(y)) < 6) return
    if (Math.abs(x) > Math.abs(y) * 1.2 && props.photos.length > 1) axis = 'page'
    else if (y > Math.abs(x) * 1.2) axis = 'dismiss'
    else return resetSwipe()
  }
  if (axis === 'dismiss') {
    pull.value = Math.max(0, y)
    return
  }
  const atEdge = x > 0 ? props.index === 0 : props.index === props.photos.length - 1
  drag.value = atEdge ? x / 4 : x
}
function finishSwipe(event: TouchEvent) {
  // A fast flick or a reversal may end between two touchmove events.
  const end = event.changedTouches?.[0]
  if (end) trackSwipe(end)
  if (axis && event.cancelable) event.preventDefault()
  if (pull.value >= 96) open.value = false
  else if (Math.abs(drag.value) >= 44) step(drag.value < 0 ? 1 : -1)
  resetSwipe()
}
</script>

<template>
  <Dialog v-model:open="open">
    <DialogContent
      :show-close="false"
      class="h-dvh max-w-none overflow-hidden rounded-none border-none bg-black/90 p-0 text-white shadow-none backdrop-blur-lg motion-reduce:animate-none"
      @close-auto-focus.prevent="restoreFocus"
    >
      <div
        class="absolute inset-0"
        @keydown.left.prevent="step(-1)"
        @keydown.right.prevent="step(1)"
      >
        <DialogTitle class="sr-only">{{ t('activities.gallery.lightbox') }}</DialogTitle>
        <div
          class="absolute inset-0 touch-pinch-zoom select-none"
          @touchstart.passive="beginSwipe"
          @touchmove.passive="moveSwipe"
          @touchcancel="resetSwipe"
          @touchend="finishSwipe"
        >
          <div
            v-for="{ photo, offset } in slides"
            :key="photo.id"
            :inert="offset !== 0"
            :aria-hidden="offset !== 0"
            :aria-busy="!imageState.has(photo.url)"
            class="absolute inset-0 flex items-center justify-center"
            :class="
              !drag &&
              !pull &&
              'motion-safe:transition-transform motion-safe:duration-200 motion-safe:ease-out'
            "
            :style="{ transform: `translate3d(calc(${offset * 100}% + ${drag}px),${pull}px,0)` }"
            @click.self="open = false"
          >
            <LoaderCircle
              v-if="!imageState.has(photo.url)"
              aria-hidden="true"
              class="absolute size-5 motion-safe:animate-spin"
            />
            <button
              v-if="imageState.get(photo.url) === 'failed'"
              type="button"
              class="inline-flex h-11 items-center gap-2 rounded-full bg-white/10 px-4 text-meta hover:bg-white/20"
              @click="imageState.delete(photo.url)"
            >
              <RefreshCw class="size-4" /> {{ t('app.error.retry') }}
            </button>
            <Image
              v-else
              :src="photo.url"
              :alt="t('activities.media.alt')"
              :draggable="false"
              loading="eager"
              :fetchpriority="offset === 0 ? 'high' : 'low'"
              class="max-h-full max-w-full object-contain motion-safe:transition-opacity"
              :class="!imageState.has(photo.url) && 'opacity-0'"
              @load="imageState.set(photo.url, 'ready')"
              @error="imageState.set(photo.url, 'failed')"
            />
          </div>
        </div>
        <div
          class="pointer-events-none absolute inset-x-4 top-4 flex items-center justify-between pt-safe"
        >
          <DialogDescription
            class="rounded-full bg-black/50 px-3 py-1 text-white tabular-nums"
            aria-live="polite"
          >
            {{ index + 1 }} / {{ photos.length }}
          </DialogDescription>
          <button
            type="button"
            class="viewer-action"
            :aria-label="t('activities.gallery.close')"
            @click="open = false"
          >
            <X class="size-5" />
          </button>
        </div>
        <template v-if="photos.length > 1">
          <button
            type="button"
            class="viewer-action absolute top-1/2 left-3 -translate-y-1/2"
            :aria-label="t('activities.gallery.previous')"
            :disabled="index === 0"
            @click="step(-1)"
          >
            <ChevronLeft class="size-6" />
          </button>
          <button
            type="button"
            class="viewer-action absolute top-1/2 right-3 -translate-y-1/2"
            :aria-label="t('activities.gallery.next')"
            :disabled="index === photos.length - 1"
            @click="step(1)"
          >
            <ChevronRight class="size-6" />
          </button>
        </template>
        <button
          v-if="canDelete && current"
          type="button"
          class="viewer-action absolute right-4 bottom-4 hover:text-destructive"
          :aria-label="t('activities.media.deleteTitle')"
          @click="emit('delete', current)"
        >
          <Trash2 class="size-4" />
        </button>
      </div>
    </DialogContent>
  </Dialog>
</template>

<style scoped>
@reference "../../../assets/main.css";
.viewer-action {
  @apply pointer-events-auto inline-flex size-11 items-center justify-center rounded-full bg-black/50 backdrop-blur-sm hover:bg-black/70 focus-visible:ring-2 focus-visible:ring-white disabled:opacity-30 motion-safe:transition-colors;
}
</style>

<script setup lang="ts">
import {
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  Download,
  Maximize2,
  Minimize2,
  RotateCcw,
} from '@lucide/vue'
import { computed, ref, watch } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { useCreationBack } from '@/composables/useCreationBack'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'

defineProps<{
  activityId: string | null
  title: string
  shortTitle?: string
  action: string
  saving: boolean
  disabled: boolean
  busy?: boolean
  notice?: string
}>()
const emit = defineEmits<{ save: []; resolve: [] }>()
const { t } = useI18n()
const route = useRoute()
const goBack = useCreationBack()
const expanded = ref(false)
const workarea = ref<HTMLElement | null>(null)
const divider = ref<HTMLElement | null>(null)
const toggle = ref<InstanceType<typeof Button> | null>(null)
const requestedSplit = ref(50)
const minSplit = 30
const maxSplit = ref(68)
const split = computed(() => Math.min(requestedSplit.value, maxSplit.value))

// Keep the tabs and first setting in reach, even while a notice is visible.
// A temporary change of height must not overwrite the rider's preferred split.
watch(
  [workarea, divider],
  ([area, bar], _, onCleanup) => {
    if (!area || !bar || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      if (!bar.offsetHeight) return
      const height = area.clientHeight - bar.offsetHeight
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
      if (height > 0)
        maxSplit.value = Math.max(50, Math.min(68, Math.floor(100 - (900 * rem) / height)))
    })
    observer.observe(area)
    observer.observe(bar)
    onCleanup(() => observer.disconnect())
  },
  { flush: 'post' },
)
let drag: { id: number; y: number; share: number; height: number } | null = null

function adjust(value: number) {
  requestedSplit.value = Math.min(maxSplit.value, Math.max(minSplit, Math.round(value)))
}
function startDrag(event: PointerEvent) {
  if (drag || event.button !== 0 || !workarea.value || !divider.value) return
  const height = workarea.value.clientHeight - divider.value.offsetHeight
  if (height <= 0) return
  drag = { id: event.pointerId, y: event.clientY, share: split.value, height }
  ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
}
function moveDrag(event: PointerEvent) {
  if (drag && event.pointerId === drag.id)
    adjust(drag.share + (100 * (event.clientY - drag.y)) / drag.height)
}
function stopDrag(event: PointerEvent) {
  if (drag?.id === event.pointerId) drag = null
}
function resolveNotice() {
  expanded.value = false
  emit('resolve')
}
function hidePanel() {
  expanded.value = true
  toggle.value?.$el.focus()
}
const resizeLabel = computed(() => t(expanded.value ? 'poster.collapse' : 'poster.expand'))
const fromStudio = computed(() => route.query?.studio === '1')
const back = computed(() => (fromStudio.value ? t('home.creation.title') : t('poster.back')))
const selection = computed(() => ({
  fromM: route.query?.fromM,
  toM: route.query?.toM,
  fromIndex: route.query?.fromIndex,
  toIndex: route.query?.toIndex,
}))
</script>

<template>
  <section
    class="editor flex min-w-0 flex-col gap-2"
    :aria-busy="busy"
    @keydown.esc="expanded = false"
  >
    <header
      class="glass flex shrink-0 flex-wrap items-center gap-x-1 rounded-card px-1 py-1 sm:gap-x-2 sm:px-2"
    >
      <Button
        v-if="activityId"
        as-child
        variant="ghost"
        size="sm"
        class="max-lg:size-12"
        :aria-label="back"
      >
        <RouterLink
          replace
          @click.capture="goBack"
          :to="{
            name: fromStudio ? 'activity-create' : 'activity',
            params: { id: activityId },
            query: selection,
          }"
        >
          <ArrowLeft aria-hidden="true" />
          <span class="hidden sm:inline">{{ back }}</span>
        </RouterLink>
      </Button>
      <h1 class="text-item-title min-w-0 flex-1 truncate" :aria-label="title">
        <span class="min-[380px]:hidden">{{ shortTitle ?? t('poster.shortTitle') }}</span>
        <span class="max-[380px]:hidden">{{ title }}</span>
      </h1>
      <Button
        v-if="$slots.preview"
        variant="ghost"
        size="icon"
        class="max-lg:size-12"
        :aria-pressed="expanded"
        :aria-label="resizeLabel"
        :title="resizeLabel"
        ref="toggle"
        @click="expanded = !expanded"
      >
        <Minimize2 v-if="expanded" aria-hidden="true" />
        <Maximize2 v-else aria-hidden="true" />
      </Button>
      <Button
        data-save
        class="max-lg:min-h-12 max-[380px]:px-2"
        :disabled="saving || disabled"
        @click="$emit('save')"
      >
        <Download class="max-[380px]:hidden" aria-hidden="true" />{{
          saving ? t('poster.saving') : action
        }}
      </Button>
      <Button
        v-if="notice"
        data-story-issue
        variant="link"
        size="sm"
        class="h-auto min-h-9 w-full whitespace-normal px-1"
        @click="resolveNotice"
      >
        <span aria-live="polite">{{ notice }}</span>
        <ChevronRight aria-hidden="true" />
      </Button>
    </header>
    <slot name="status" />
    <div
      v-if="$slots.preview"
      ref="workarea"
      class="workarea grid min-h-0 flex-1 gap-x-2"
      :class="{ expanded }"
      :style="{ '--preview': split + 'fr', '--settings': 100 - split + 'fr' }"
    >
      <div
        class="stage relative grid min-h-0 min-w-0 place-items-center overflow-hidden rounded-card border bg-muted/60"
      >
        <slot name="preview" />
      </div>
      <div v-show="!expanded" ref="divider" class="divider flex items-center gap-2">
        <Button
          data-reset-split
          variant="ghost"
          size="icon-lg"
          :aria-label="t('poster.split.reset')"
          :title="t('poster.split.reset')"
          @click="adjust(50)"
        >
          <RotateCcw aria-hidden="true" />
        </Button>
        <div
          role="separator"
          tabindex="0"
          aria-orientation="horizontal"
          :aria-label="t('poster.split.label')"
          :aria-valuemin="minSplit"
          :aria-valuemax="maxSplit"
          :aria-valuenow="split"
          :aria-valuetext="split + '%'"
          class="flex h-10 flex-1 cursor-row-resize touch-none items-center justify-center rounded-input focus-visible:ring-2 focus-visible:ring-ring"
          @pointerdown="startDrag"
          @pointermove="moveDrag"
          @pointerup="stopDrag"
          @pointercancel="stopDrag"
          @lostpointercapture="stopDrag"
          @keydown.up.prevent="adjust(split - 5)"
          @keydown.down.prevent="adjust(split + 5)"
          @keydown.home.prevent="adjust(minSplit)"
          @keydown.end.prevent="adjust(maxSplit)"
        >
          <span class="h-1.5 w-16 rounded-full bg-muted-foreground/60" />
        </div>
        <Button
          data-hide-panel
          variant="ghost"
          size="icon-lg"
          :aria-label="t('poster.split.hide')"
          :title="t('poster.split.hide')"
          @click="hidePanel"
        >
          <ChevronDown aria-hidden="true" />
        </Button>
      </div>
      <Card v-show="!expanded" class="flex min-h-0 min-w-0 flex-col gap-3 overflow-hidden">
        <slot />
      </Card>
    </div>
  </section>
</template>

<style scoped>
.editor {
  height: calc(100dvh - env(safe-area-inset-top) - env(safe-area-inset-bottom) - 6.5rem);
}
.workarea {
  grid-template-rows: minmax(0, var(--preview)) 2.5rem minmax(
      min(9rem, 50% - 1.25rem),
      var(--settings)
    );
}
.workarea.expanded {
  grid-template-rows: minmax(0, 1fr);
  grid-template-columns: minmax(0, 1fr);
}
.stage {
  container-type: size;
}
@media (min-width: 64rem), (max-height: 32rem) and (orientation: landscape) {
  .divider {
    display: none;
  }
}
@media (min-width: 64rem) {
  .editor {
    height: calc(100dvh - env(safe-area-inset-top) - 5rem);
  }
  .workarea {
    grid-template-rows: minmax(0, 1fr);
    grid-template-columns: minmax(0, 1fr) minmax(23rem, 32%);
  }
}
@media (max-height: 32rem) and (orientation: landscape) {
  .workarea {
    grid-template-rows: minmax(0, 1fr);
    grid-template-columns: minmax(0, 1fr) minmax(19rem, 50%);
  }
}
</style>

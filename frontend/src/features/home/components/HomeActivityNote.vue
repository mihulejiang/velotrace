<script setup lang="ts">
import { computed, inject, onBeforeUnmount, onMounted, reactive, ref, useId } from 'vue'
import { useI18n } from 'vue-i18n'
import { ChartNoAxesColumn, ChevronDown } from '@lucide/vue'
import { CollapsibleContent, CollapsibleRoot, CollapsibleTrigger } from 'reka-ui'
import { SafeHtml } from '@/components/ui/safe-html'
import { openNotesKey } from '@/features/home/composables/useFeedReturn'

const props = defineProps<{ source: string; activityId: string }>()
const { t } = useI18n()
const openNotes = inject(openNotesKey, () => reactive(new Set<string>()), true)
const interacted = ref(false)
const expanded = computed({
  get: () => openNotes.has(props.activityId),
  set(open: boolean) {
    interacted.value = true
    if (open) openNotes.add(props.activityId)
    else openNotes.delete(props.activityId)
  },
})
const id = useId()
// Only a complete, standalone report can be folded under its own heading.
const report = computed(
  () => props.source.trim().match(/^【([^】\n]+)】\s*\n[\s\S]+\n【\1结束】$/u)?.[1],
)
const note = ref<HTMLElement>()
const fullHeight = ref(0)
let observer: ResizeObserver | undefined
onMounted(() => {
  if (!note.value) return
  observer = new ResizeObserver(([entry]) => {
    if (entry) fullHeight.value = Math.ceil(entry.contentRect.height)
  })
  observer.observe(note.value)
})
onBeforeUnmount(() => observer?.disconnect())
</script>

<template>
  <CollapsibleRoot v-if="report" v-model:open="expanded" class="ride-note">
    <CollapsibleTrigger class="note-action">
      <ChartNoAxesColumn class="size-4" aria-hidden="true" />
      {{ report }}
      <ChevronDown class="chevron" aria-hidden="true" />
    </CollapsibleTrigger>
    <CollapsibleContent class="overflow-hidden" :class="{ report: interacted }">
      <SafeHtml :source="source" markdown class="pt-2 text-body" />
    </CollapsibleContent>
  </CollapsibleRoot>
  <div v-else class="ride-note flex items-start gap-2">
    <div
      :id="id"
      :inert="fullHeight > 40 && !expanded"
      class="min-w-0 flex-1 overflow-hidden text-meta leading-5 motion-safe:transition-[max-height] motion-safe:duration-200"
      :style="{ maxHeight: expanded ? (fullHeight ? fullHeight + 'px' : undefined) : '40px' }"
    >
      <div ref="note" class="flow-root">
        <SafeHtml :source="source" markdown />
      </div>
    </div>
    <button
      v-if="fullHeight > 40"
      type="button"
      class="note-action"
      :aria-expanded="expanded"
      :aria-controls="id"
      @click="expanded = !expanded"
    >
      {{ t(expanded ? 'home.feed.showLess' : 'home.feed.showMore') }}
      <ChevronDown class="chevron" aria-hidden="true" />
    </button>
  </div>
</template>

<style scoped>
@reference "../../../assets/main.css";
.ride-note {
  @apply relative z-10 min-w-0 wrap-anywhere text-body;
}
.note-action {
  @apply -my-1 flex min-h-7 shrink-0 items-center gap-1.5 rounded-input text-meta font-medium transition-colors hover:text-primary focus-visible:ring-2 focus-visible:ring-ring;
}
.chevron {
  @apply size-3.5 motion-safe:transition-transform;
}
[aria-expanded='true'] .chevron {
  transform: rotate(180deg);
}
@media (prefers-reduced-motion: no-preference) {
  .report[data-state='open'] {
    animation: disclose 200ms ease-out;
  }
  .report[data-state='closed'] {
    animation: disclose 160ms ease-in reverse;
  }
}
@keyframes disclose {
  from {
    height: 0;
    opacity: 0;
  }
  to {
    height: var(--reka-collapsible-content-height);
    opacity: 1;
  }
}
</style>

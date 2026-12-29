<script setup lang="ts">
import { ArrowLeft, Download, Maximize2, Minimize2 } from '@lucide/vue'
import { computed, ref } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'

defineProps<{
  activityId: string | null
  title: string
  action: string
  saving: boolean
  disabled: boolean
  busy?: boolean
}>()
defineEmits<{ save: [] }>()
const { t } = useI18n()
const route = useRoute()
const expanded = ref(false)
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
    <header class="glass flex shrink-0 items-center gap-2 rounded-card px-2 py-1">
      <Button
        v-if="activityId"
        as-child
        variant="ghost"
        size="sm"
        class="max-lg:size-12"
        :aria-label="back"
      >
        <RouterLink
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
      <h1 class="text-item-title me-auto truncate">{{ title }}</h1>
      <Button
        v-if="$slots.preview"
        variant="ghost"
        size="icon"
        class="max-lg:size-12"
        :aria-pressed="expanded"
        :aria-label="resizeLabel"
        :title="resizeLabel"
        :disabled="disabled && !expanded"
        @click="expanded = !expanded"
      >
        <Minimize2 v-if="expanded" aria-hidden="true" />
        <Maximize2 v-else aria-hidden="true" />
      </Button>
      <Button
        data-save
        class="max-lg:min-h-12"
        :disabled="saving || disabled"
        @click="$emit('save')"
      >
        <Download aria-hidden="true" />{{ saving ? t('poster.saving') : action }}
      </Button>
    </header>
    <slot name="status" />
    <div v-if="$slots.preview" class="workarea grid min-h-0 flex-1 gap-2" :class="{ expanded }">
      <div
        class="stage relative grid min-h-0 min-w-0 place-items-center overflow-hidden rounded-card border bg-muted/60"
      >
        <slot name="preview" />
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
  grid-template-rows: minmax(0, 45fr) minmax(0, 55fr);
}
.workarea.expanded {
  grid-template-rows: minmax(0, 1fr);
  grid-template-columns: minmax(0, 1fr);
}
.stage {
  container-type: size;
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

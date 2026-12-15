<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { ChevronDown, Flame, Grid3x3, Images, Settings2 } from '@lucide/vue'
import RideMapLayers from '@/components/map/RideMapLayers.vue'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Segmented } from '@/components/ui/segmented'
import { isOverlayAllowedByCsp, overlayTemplate } from '../utils/overlayTiles'
import type { BasemapId } from '@/features/activities/utils/map3d'
import type { HeatmapRenderMode } from '../utils/heatmapQuery'
import type { ExplorerData } from '../types'

const props = defineProps<{ explorer: ExplorerData | null; gallery: boolean; presetUrl?: string }>()
const emit = defineEmits<{ square: [] }>()
const mode = defineModel<HeatmapRenderMode>('mode', { required: true })
const basemap = defineModel<BasemapId>('basemap', { required: true })
const terrain = defineModel<boolean>('terrain', { required: true })
const photos = defineModel<boolean>('photos', { required: true })
const grid = defineModel<boolean>('grid', { required: true })
const overlayUrl = defineModel<string>('overlayUrl', { required: true })
const overlayOpacity = defineModel<number>('overlayOpacity', { required: true })
const opacity = defineModel<number>('opacity', { required: true })
const radius = defineModel<number>('radius', { required: true })
const height = defineModel<number>('height', { required: true })
const { t } = useI18n()
const savedUrl = ref(overlayUrl.value || props.presetUrl || '')
const usingPreset = computed(() => !!props.presetUrl && savedUrl.value === props.presetUrl)
const draft = ref('')
const editing = ref(false)
const overlayError = ref<'invalid' | 'blockedByCsp' | null>(null)

function toggleOverlay(enabled: boolean) {
  editing.value = false
  overlayUrl.value = enabled ? savedUrl.value : ''
}

function toggleEditor() {
  draft.value = savedUrl.value
  overlayError.value = null
  editing.value = !editing.value
}

function applyOverlay() {
  const url = overlayTemplate(draft.value)
  if (!url || !isOverlayAllowedByCsp(url)) {
    overlayError.value = url ? 'blockedByCsp' : 'invalid'
    editing.value = true
    return
  }
  savedUrl.value = url
  overlayUrl.value = url
  editing.value = false
}

function clearOverlay() {
  savedUrl.value = props.presetUrl || ''
  overlayUrl.value = ''
  draft.value = ''
  editing.value = false
}

const footprints = computed(() => [
  { value: 'lines' as const, label: t('activities.heatmap.modeLines') },
  { value: 'points' as const, label: t('activities.heatmap.modePoints') },
])
</script>

<template>
  <RideMapLayers v-model:basemap="basemap" v-model:terrain="terrain">
    <template #overlays>
      <Switch v-model="grid" class="flex-row-reverse justify-between"
        ><span class="flex items-center gap-2 text-meta"
          ><Grid3x3 class="size-4" />{{ t('activities.heatmap.explorer.layer') }}</span
        ></Switch
      >
      <div v-if="grid && explorer" class="rounded-input bg-muted p-2 text-hint">
        <dl class="flex justify-between gap-1">
          <div>
            <dt>{{ t('activities.heatmap.explorer.tiles') }}</dt>
            <dd>{{ explorer.tileCount }}</dd>
          </div>
          <div>
            <dt>{{ t('activities.heatmap.explorer.cluster') }}</dt>
            <dd>{{ explorer.clusterSize }}</dd>
          </div>
          <div>
            <dt>{{ t('activities.heatmap.explorer.square') }}</dt>
            <dd>{{ explorer.squareSize }} × {{ explorer.squareSize }}</dd>
          </div>
        </dl>
        <button
          v-if="explorer.square"
          class="mt-2 text-primary"
          type="button"
          @click="emit('square')"
        >
          {{ t('activities.heatmap.explorer.showSquare') }}
        </button>
      </div>
      <Switch
        :model-value="gallery || photos"
        :disabled="gallery"
        class="flex-row-reverse justify-between"
        @update:model-value="photos = $event"
        ><span class="flex items-center gap-2 text-meta"
          ><Images class="size-4" />{{ t('activities.heatmap.photos.layer') }}</span
        ></Switch
      >
      <div class="flex flex-col gap-1">
        <Switch
          v-if="usingPreset"
          :model-value="!!overlayUrl"
          :aria-label="t('activities.heatmap.overlay.title')"
          class="flex-row-reverse justify-between"
          @update:model-value="toggleOverlay"
        >
          <span class="flex items-center gap-2 text-meta">
            <Flame class="size-4" />{{ t('activities.heatmap.overlay.title') }}
          </span>
        </Switch>
        <div v-else class="flex items-center justify-between gap-2">
          <button
            type="button"
            class="flex min-h-8 min-w-0 flex-1 items-center gap-2 rounded-input text-start text-meta text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            :aria-expanded="editing"
            @click="toggleEditor"
          >
            <Flame class="size-4 shrink-0" />
            <span>{{ t('activities.heatmap.overlay.title') }}</span>
            <span v-if="!savedUrl && !editing" class="ms-auto text-hint text-primary">{{
              t('activities.heatmap.overlay.configure')
            }}</span>
            <ChevronDown
              class="size-4 shrink-0 transition-transform"
              :class="{ 'rotate-180': editing }"
            />
          </button>
          <Switch
            v-if="savedUrl"
            :aria-label="t('activities.heatmap.overlay.title')"
            :model-value="!!overlayUrl"
            @update:model-value="toggleOverlay"
          />
        </div>
        <form v-if="editing" class="flex flex-col gap-2" @submit.prevent="applyOverlay">
          <label class="flex flex-col gap-1 text-hint">
            {{ t('activities.heatmap.overlay.address') }}
            <Input
              v-model="draft"
              autocomplete="off"
              autocapitalize="off"
              :spellcheck="false"
              placeholder="/tiles/{z}/{x}/{y}.png"
              :aria-invalid="!!overlayError"
              @input="overlayError = null"
            />
          </label>
          <p v-if="overlayError" role="alert" class="text-field-error break-words">
            {{ t(`activities.heatmap.overlay.${overlayError}`) }}
          </p>
          <p class="text-hint text-muted-foreground">{{ t('activities.heatmap.overlay.hint') }}</p>
          <div class="flex justify-end gap-1">
            <Button
              v-if="savedUrl && !usingPreset"
              type="button"
              size="sm"
              variant="ghostDestructive"
              class="me-auto"
              @click="clearOverlay"
            >
              {{ t('activities.heatmap.overlay.clear') }}
            </Button>
            <Button type="button" size="sm" variant="ghost" @click="toggleEditor">{{
              t('app.close')
            }}</Button>
            <Button type="submit" size="sm" :disabled="!draft.trim()">{{
              t('activities.heatmap.overlay.apply')
            }}</Button>
          </div>
        </form>
        <div v-else-if="overlayUrl" class="flex items-center gap-2 text-hint">
          <span>{{ t('activities.heatmap.overlay.opacity') }}</span>
          <input
            v-model.number="overlayOpacity"
            type="range"
            min=".05"
            max="1"
            step=".05"
            :aria-label="t('activities.heatmap.overlay.opacity')"
            :aria-valuetext="Math.round(overlayOpacity * 100) + '%'"
            class="min-w-0 flex-1 accent-primary"
          />
          <span class="w-9 text-end text-primary tabular-nums"
            >{{ Math.round(overlayOpacity * 100) }}%</span
          >
          <button
            v-if="usingPreset"
            type="button"
            class="grid size-8 shrink-0 place-items-center rounded-input text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            :aria-label="t('activities.heatmap.overlay.address')"
            :title="t('activities.heatmap.overlay.address')"
            @click="toggleEditor"
          >
            <Settings2 class="size-4" />
          </button>
        </div>
      </div>
    </template>
    <template v-if="mode === 'lines' || mode === 'points'">
      <Segmented
        v-model="mode"
        block
        size="sm"
        class="bg-muted"
        :options="footprints"
        :label="t('activities.heatmap.modeLabel')"
      />
      <template v-if="mode === 'points'">
        <label class="flex items-center justify-between text-meta"
          >{{ t('activities.heatmap.intensity') }}
          <input
            v-model.number="opacity"
            type="range"
            min=".1"
            max="1"
            step=".05"
            class="w-32 accent-primary"
        /></label>
        <label class="flex items-center justify-between text-meta"
          >{{ t('activities.heatmap.radius') }}
          <input
            v-model.number="radius"
            type="range"
            min=".5"
            max="2.5"
            step=".1"
            class="w-32 accent-primary"
        /></label>
      </template>
    </template>
    <label v-else class="flex flex-col gap-1.5 text-meta">
      <span class="flex justify-between"
        >{{ t(mode === 'lines3d' ? 'activities.heatmap.height' : 'activities.heatmap.relief') }}
        <span class="text-primary tabular-nums">{{ height }}×</span></span
      >
      <input
        v-model.number="height"
        type="range"
        :min="mode === 'lines3d' ? 0.25 : 1"
        :max="mode === 'lines3d' ? 2 : 6"
        step="0.25"
        class="w-full accent-primary"
      />
    </label>
    <label v-if="mode === 'lines3d'" class="flex flex-col gap-1.5 text-meta">
      <span class="flex justify-between">
        {{ t('activities.heatmap.intensity') }}
        <span class="text-primary tabular-nums">{{ Math.round(opacity * 100) }}%</span>
      </span>
      <input
        v-model.number="opacity"
        type="range"
        min=".1"
        max="1"
        step=".05"
        :aria-label="t('activities.heatmap.intensity')"
        :aria-valuetext="Math.round(opacity * 100) + '%'"
        class="w-full accent-primary"
      />
    </label>
  </RideMapLayers>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { Check, Grid3x3, Images, Layers, Mountain } from '@lucide/vue'
import satellitePreview from '@/assets/globe-satellite.webp'
import standardPreview from '@/assets/globe-osm.webp'
import darkPreview from '@/assets/globe-dark.webp'
import { Switch } from '@/components/ui/switch'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Segmented } from '@/components/ui/segmented'
import { BASEMAP_PRESETS, type BasemapId } from '@/features/activities/utils/map3d'
import type { HeatmapRenderMode } from '../utils/heatmapQuery'
import type { ExplorerData } from '../types'

defineProps<{ explorer: ExplorerData | null; gallery: boolean }>()
const emit = defineEmits<{ square: [] }>()
const mode = defineModel<HeatmapRenderMode>('mode', { required: true })
const basemap = defineModel<BasemapId>('basemap', { required: true })
const terrain = defineModel<boolean>('terrain', { required: true })
const photos = defineModel<boolean>('photos', { required: true })
const grid = defineModel<boolean>('grid', { required: true })
const opacity = defineModel<number>('opacity', { required: true })
const radius = defineModel<number>('radius', { required: true })
const height = defineModel<number>('height', { required: true })
const { t } = useI18n()
const previews = { satellite: satellitePreview, osm: standardPreview, dark: darkPreview }
const footprints = computed(() => [
  { value: 'lines' as const, label: t('activities.heatmap.modeLines') },
  { value: 'points' as const, label: t('activities.heatmap.modePoints') },
])
</script>

<template>
  <Popover>
    <PopoverTrigger
      class="inline-flex h-10 items-center gap-2 rounded-input border border-border/70 bg-card/95 px-3 text-meta hover:bg-muted data-[state=open]:text-primary"
      :aria-label="t('activities.heatmap.layers')"
      :title="t('activities.heatmap.layers')"
    >
      <Layers class="size-4" /><span class="hidden xl:inline">{{
        t('activities.heatmap.layers')
      }}</span>
    </PopoverTrigger>
    <PopoverContent
      :collision-padding="12"
      class="flex max-h-[min(72svh,var(--reka-popover-content-available-height))] w-72 flex-col gap-3 overflow-y-auto rounded-card p-4"
    >
      <div class="flex gap-2" role="group" :aria-label="t('activities.heatmap.basemapLabel')">
        <button
          v-for="p in BASEMAP_PRESETS"
          :key="p.id"
          type="button"
          class="flex min-w-0 flex-1 flex-col items-center gap-1.5 text-hint"
          :class="basemap === p.id && 'text-primary'"
          :aria-pressed="basemap === p.id"
          @click="basemap = p.id"
        >
          <span
            class="relative h-12 w-full overflow-hidden rounded-input border"
            :class="basemap === p.id ? 'ring-2 ring-primary' : 'border-border'"
          >
            <img class="size-full object-cover" alt="" :src="previews[p.id]" />
            <Check
              v-if="basemap === p.id"
              class="absolute right-1 bottom-1 size-4 rounded-full bg-primary p-0.5 text-primary-foreground"
            /> </span
          >{{ t(p.labelKey) }}
        </button>
      </div>
      <div class="flex flex-col gap-2 border-y py-2">
        <Switch v-model="terrain" class="flex-row-reverse justify-between"
          ><span class="flex items-center gap-2 text-meta"
            ><Mountain class="size-4" />{{ t('activities.map3d.mode3d') }}</span
          ></Switch
        >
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
      </div>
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
    </PopoverContent>
  </Popover>
</template>

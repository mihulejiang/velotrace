<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { Check, Layers, Mountain } from '@lucide/vue'
import satellitePreview from '@/assets/globe-satellite.webp'
import standardPreview from '@/assets/globe-osm.webp'
import darkPreview from '@/assets/globe-dark.webp'
import { Switch } from '@/components/ui/switch'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { BASEMAP_PRESETS, type BasemapId } from '@/features/activities/utils/map3d'

const basemap = defineModel<BasemapId>('basemap', { required: true })
const terrain = defineModel<boolean>('terrain', { required: true })
const { t } = useI18n()
const previews = { satellite: satellitePreview, osm: standardPreview, dark: darkPreview }
</script>

<template>
  <Popover>
    <PopoverTrigger
      class="map-panel-surface inline-flex h-10 shrink-0 items-center justify-center gap-2 rounded-input border border-border/70 bg-card/95 px-3 text-meta transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:text-primary max-lg:size-11 max-lg:px-0"
      :aria-label="t('activities.heatmap.layers')"
      :title="t('activities.heatmap.layers')"
    >
      <Layers class="size-4" /><span class="hidden xl:inline">{{
        t('activities.heatmap.layers')
      }}</span>
    </PopoverTrigger>
    <PopoverContent
      :collision-padding="12"
      :aria-label="t('activities.heatmap.layers')"
      class="flex max-h-[min(72svh,var(--reka-popover-content-available-height))] w-72 max-w-(--reka-popover-content-available-width) flex-col gap-3 overflow-y-auto overscroll-contain rounded-card p-4 *:shrink-0 max-lg:[&_button]:min-h-11 max-lg:[&_input[type=range]]:min-h-11 max-lg:[&_label]:min-h-11"
    >
      <div class="flex gap-2" role="group" :aria-label="t('activities.heatmap.basemapLabel')">
        <button
          v-for="p in BASEMAP_PRESETS"
          :key="p.id"
          type="button"
          class="flex min-w-0 flex-1 flex-col items-center gap-1.5 rounded-input text-hint wrap-anywhere transition-colors hover:text-primary focus-visible:ring-2 focus-visible:ring-ring"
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
        <slot name="overlays" />
      </div>
      <slot />
    </PopoverContent>
  </Popover>
</template>

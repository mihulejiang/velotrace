<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, type HTMLAttributes } from 'vue'

import { useTheme } from '@/composables/useTheme'
import { cn } from '@/lib/utils'
import { useRoutePreviewQuery } from '@/features/heatmap/composables/useHeatmapQuery'
import { buildStaticMap, type FitBox } from '@/features/activities/utils/staticMap'

/**
 * Static basemap + route preview for an activity row or card. Raster tiles are
 * plain `<img>`s and the route is SVG, so a feed of previews costs no WebGL
 * contexts. The `card` variant keeps the route on the right and fades the map
 * out towards the left, into the card's own content; the `thumb` variant fills
 * a small square. Renders the default slot (e.g. a sport icon) until a route
 * with at least two points is available.
 */
const props = withDefaults(
  defineProps<{
    activityId: string
    variant?: 'card' | 'thumb'
    /** Whether the viewer may see this activity's map. */
    enabled?: boolean
    class?: HTMLAttributes['class']
  }>(),
  { variant: 'card', enabled: true, class: undefined },
)

// Keyless Esri basemaps already allowed by the CSP: the dark canvas (as on the
// heatmap) and, in light mode, World Topo desaturated below, because Esri's light
// canvas washes out on a white card.
const TILE_TEMPLATES = {
  dark: 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}',
  light:
    'https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}',
} as const

const { theme } = useTheme()
const query = useRoutePreviewQuery(
  () => props.activityId,
  () => props.enabled,
)

const root = ref<HTMLElement | null>(null)
const size = ref({ width: 0, height: 0 })
let observer: ResizeObserver | null = null

onMounted(() => {
  if (!root.value) return
  observer = new ResizeObserver(([entry]) => {
    if (!entry) return
    size.value = {
      width: Math.round(entry.contentRect.width),
      height: Math.round(entry.contentRect.height),
    }
  })
  observer.observe(root.value)
})
onBeforeUnmount(() => observer?.disconnect())

const fitBox = computed<FitBox>(() => {
  const { width, height } = size.value
  if (props.variant === 'thumb') {
    return { left: 4, top: 4, right: width - 4, bottom: height - 4 }
  }
  // The left part of a card preview is faded out, so the route lives on the right.
  // Leave the top corner clear for the source link and actions on narrow cards.
  return { left: width * 0.38, top: width < 440 ? 40 : 14, right: width - 14, bottom: height - 14 }
})

const layout = computed(() => {
  const points = query.data.value
  if (!points || points.length < 2) return null
  return buildStaticMap(points, {
    width: size.value.width,
    height: size.value.height,
    fit: fitBox.value,
    tileTemplate: TILE_TEMPLATES[theme.value === 'dark' ? 'dark' : 'light'],
    // One zoom level sharper on high-DPI screens.
    tileSize: typeof window !== 'undefined' && window.devicePixelRatio >= 1.5 ? 128 : 256,
  })
})

const pathD = computed(() =>
  layout.value
    ? layout.value.path
        .map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`)
        .join(' ')
    : '',
)
const start = computed(() => layout.value?.path[0] ?? null)
const end = computed(() => layout.value?.path[layout.value.path.length - 1] ?? null)

const loadedTiles = ref(0)
const fadeMask =
  props.variant === 'card'
    ? {
        maskImage: 'linear-gradient(to right, transparent 0%, #000 52%)',
        WebkitMaskImage: 'linear-gradient(to right, transparent 0%, #000 52%)',
      }
    : undefined
</script>

<template>
  <div
    ref="root"
    aria-hidden="true"
    :class="cn('pointer-events-none relative overflow-hidden', props.class)"
  >
    <div v-if="layout" class="absolute inset-0" :style="fadeMask">
      <!-- Tiles fade in once the first one arrives; the route shows straight away. -->
      <div
        class="absolute inset-0 transition-opacity duration-300"
        :class="[
          loadedTiles > 0 ? 'opacity-100' : 'opacity-0',
          theme === 'light' && 'saturate-[0.35]',
        ]"
      >
        <img
          v-for="tile in layout.tiles"
          :key="tile.key"
          :src="tile.url"
          alt=""
          loading="lazy"
          decoding="async"
          draggable="false"
          referrerpolicy="strict-origin-when-cross-origin"
          class="absolute max-w-none select-none"
          :style="{
            left: `${tile.left}px`,
            top: `${tile.top}px`,
            width: `${layout.tileSize}px`,
            height: `${layout.tileSize}px`,
          }"
          @load="loadedTiles++"
        />
      </div>
      <svg class="absolute inset-0 size-full" :viewBox="`0 0 ${size.width} ${size.height}`">
        <path
          :d="pathD"
          class="fill-none stroke-primary opacity-30"
          :stroke-width="variant === 'thumb' ? 4 : 7"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
        <path
          :d="pathD"
          class="fill-none stroke-primary"
          :stroke-width="variant === 'thumb' ? 1.75 : 2.5"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
        <template v-if="variant === 'card'">
          <circle
            v-if="start"
            :cx="start[0]"
            :cy="start[1]"
            r="3.5"
            class="fill-goal stroke-card"
            stroke-width="1.5"
          />
          <circle
            v-if="end"
            :cx="end[0]"
            :cy="end[1]"
            r="3.5"
            class="fill-hr stroke-card"
            stroke-width="1.5"
          />
        </template>
      </svg>
    </div>
    <slot v-else />
  </div>
</template>

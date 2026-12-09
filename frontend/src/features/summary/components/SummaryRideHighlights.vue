<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'

import type { ActivitySummary as ActivityRecord } from '@/features/activities/types'
import type { Units } from '@/features/activities/utils/format'
import type { UnitKey } from '@/i18n'

import { Card } from '@/components/ui/card'
import { useUnitFormat } from '@/composables/useUnitFormat'
import {
  clockLabel,
  localStartMinute,
  rideBests,
  rideStamp,
  startWindow,
} from '@/features/summary/utils/dashboard'
import { formatFixed } from '@/utils/formatNumber'
import { kmToMiles } from '@/utils/units'

const props = defineProps<{
  /** The period's rides. */
  activities: ActivityRecord[]
  units: Units
}>()

const { t } = useI18n()
const { unitLabel } = useUnitFormat()

const imperial = computed(() => props.units === 'imperial')
const distUnit = computed<UnitKey>(() => (imperial.value ? 'mi' : 'km'))
const dist = (m: number) => (imperial.value ? kmToMiles(m / 1000) : m / 1000)

const MAX_ROWS = 6

/** The longest rides, farthest first, with their bar width against the farthest. */
const ranked = computed(() => {
  const sorted = [...props.activities].sort((a, b) => b.distance - a.distance).slice(0, MAX_ROWS)
  const top = sorted[0]?.distance ?? 1
  return sorted.map((a) => ({
    activity: a,
    stamp: rideStamp(a.startTime, a.timezone),
    width: top > 0 ? Math.max(4, (a.distance / top) * 100) : 0,
    time: clock(a.totalTimerTime ?? a.totalElapsedTime),
  }))
})

const totalDistance = computed(() => props.activities.reduce((s, a) => s + a.distance, 0))

function clock(seconds: number | null): string {
  if (seconds === null) return '--'
  const s = Math.round(seconds)
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
}

const bests = computed(() => {
  const b = rideBests(props.activities)
  const speed = (ms: number) => (imperial.value ? kmToMiles(ms * 3.6) : ms * 3.6)
  const elev = (m: number) => (imperial.value ? m * 3.28084 : m)
  const time = (s: number) => s / 3600
  return [
    b.longest && {
      key: 'longest',
      activity: b.longest,
      value: formatFixed(dist(b.longest.distance), 2),
      unit: unitLabel(distUnit.value),
    },
    b.fastest && {
      key: 'fastest',
      activity: b.fastest,
      value: formatFixed(speed(b.fastest.averageSpeed ?? 0), 1),
      unit: unitLabel(imperial.value ? 'mph' : 'kmh'),
    },
    b.climbiest && {
      key: 'climbiest',
      activity: b.climbiest,
      value: formatFixed(elev(b.climbiest.elevationGain ?? 0), 0),
      unit: unitLabel(imperial.value ? 'ft' : 'm'),
    },
    b.longestTime && {
      key: 'longestTime',
      activity: b.longestTime,
      value: formatFixed(
        time(b.longestTime.totalTimerTime ?? b.longestTime.totalElapsedTime ?? 0),
        2,
      ),
      unit: unitLabel('h'),
    },
  ].filter((x) => !!x)
})

// --- 24-hour clock ---
const DIAL_R = 64
const starts = computed(() =>
  props.activities.flatMap((a) => {
    const m = localStartMinute(a.startTime, a.timezone)
    return m === null ? [] : [m]
  }),
)
const window_ = computed(() => startWindow(starts.value))

/** Point on the dial for a minute of the day (midnight at the top, clockwise). */
function dialPoint(minute: number, r: number): { x: number; y: number } {
  const a = (minute / 1440) * Math.PI * 2
  return { x: Math.sin(a) * r, y: -Math.cos(a) * r }
}

/** Arc along the dial over the window the rides start in. */
const windowArc = computed(() => {
  const w = window_.value
  if (!w) return null
  const span = (w.to - w.from + 1440) % 1440
  if (span < 1) return null
  const a = dialPoint(w.from, DIAL_R)
  const b = dialPoint(w.to, DIAL_R)
  return `M${a.x.toFixed(2)},${a.y.toFixed(2)} A${DIAL_R},${DIAL_R} 0 ${span > 720 ? 1 : 0} 1 ${b.x.toFixed(2)},${b.y.toFixed(2)}`
})

const ticks = Array.from({ length: 24 }, (_, h) => h)
</script>

<template>
  <div class="grid gap-3 lg:grid-cols-3">
    <!-- Rides ranked by distance. -->
    <Card
      padding="none"
      class="dash-rise flex min-w-0 flex-col gap-3 p-5"
      :style="{ animationDelay: '240ms' }"
    >
      <div class="flex items-baseline justify-between gap-2">
        <h2 class="text-section-heading font-semibold">
          {{ t('summary.dash.rides.title', { n: activities.length }) }}
        </h2>
        <p class="truncate text-hint">
          {{
            t('summary.dash.rides.total', {
              dist: formatFixed(dist(totalDistance), 2),
              unit: unitLabel(distUnit),
            })
          }}
        </p>
      </div>
      <ul class="flex flex-col gap-2.5">
        <li v-for="(r, i) in ranked" :key="r.activity.id">
          <RouterLink
            :to="{ name: 'activity', params: { id: r.activity.id } }"
            class="group grid grid-cols-[4.75rem_1fr_3.5rem_3.75rem] items-center gap-2.5 text-[11px]"
            :title="r.activity.name"
          >
            <span class="text-muted-foreground tabular-nums">{{ r.stamp }}</span>
            <span class="h-1.5 overflow-hidden rounded-full bg-foreground/6">
              <span
                class="dash-grow-x block h-full rounded-full bg-linear-to-r from-primary/35 to-primary transition-opacity group-hover:opacity-100"
                :class="i === 0 ? 'opacity-100' : 'opacity-75'"
                :style="{ width: `${r.width}%`, animationDelay: `${300 + i * 50}ms` }"
              />
            </span>
            <span class="text-end font-semibold tabular-nums group-hover:text-primary">{{
              formatFixed(dist(r.activity.distance), 2)
            }}</span>
            <span class="text-end text-muted-foreground tabular-nums">{{ r.time }}</span>
          </RouterLink>
        </li>
      </ul>
    </Card>

    <!-- The period's bests. -->
    <Card
      padding="none"
      class="dash-rise flex min-w-0 flex-col gap-3 p-5"
      :style="{ animationDelay: '290ms' }"
    >
      <div class="flex items-baseline justify-between gap-2">
        <h2 class="text-section-heading font-semibold">{{ t('summary.dash.bests.title') }}</h2>
        <p class="text-eyebrow max-sm:hidden">{{ t('summary.dash.bests.code') }}</p>
      </div>
      <ul
        class="flex flex-col overflow-hidden rounded-xl border border-(--surface-border) bg-foreground/[0.02]"
      >
        <li
          v-for="b in bests"
          :key="b.key"
          class="border-b border-(--surface-border) last:border-b-0"
        >
          <RouterLink
            :to="{ name: 'activity', params: { id: b.activity.id } }"
            class="flex items-center justify-between gap-3 px-3.5 py-3 transition-colors hover:bg-foreground/[0.03]"
            :title="b.activity.name"
          >
            <span class="text-[12px] text-muted-foreground">{{
              t(`summary.dash.bests.${b.key}`)
            }}</span>
            <span class="text-[15px] font-semibold tabular-nums"
              >{{ b.value }} <span class="text-unit">{{ b.unit }}</span></span
            >
          </RouterLink>
        </li>
      </ul>
    </Card>

    <!-- When the rides start, on a 24-hour dial. -->
    <Card
      padding="none"
      class="dash-rise flex min-w-0 flex-col gap-3 p-5"
      :style="{ animationDelay: '340ms' }"
    >
      <div class="flex items-baseline justify-between gap-2">
        <h2 class="text-section-heading font-semibold">{{ t('summary.dash.clock.title') }}</h2>
        <p class="text-hint">{{ t('summary.dash.clock.count', { n: starts.length }) }}</p>
      </div>
      <div class="flex flex-1 items-center gap-5">
        <svg viewBox="-84 -84 168 168" class="size-40 shrink-0" aria-hidden="true">
          <circle r="64" fill="none" stroke="currentColor" class="text-foreground/10" />
          <line
            v-for="h in ticks"
            :key="h"
            :x1="dialPoint(h * 60, h % 6 === 0 ? 56 : 60).x"
            :y1="dialPoint(h * 60, h % 6 === 0 ? 56 : 60).y"
            :x2="dialPoint(h * 60, 64).x"
            :y2="dialPoint(h * 60, 64).y"
            stroke="currentColor"
            :class="h % 6 === 0 ? 'text-foreground/35' : 'text-foreground/15'"
          />
          <text
            v-for="h in [0, 6, 12, 18]"
            :key="`l${h}`"
            :x="dialPoint(h * 60, 75).x"
            :y="dialPoint(h * 60, 75).y"
            text-anchor="middle"
            dominant-baseline="central"
            class="fill-muted-foreground text-[9px]"
          >
            {{ h }}
          </text>
          <text
            text-anchor="middle"
            dominant-baseline="central"
            class="fill-muted-foreground text-[10px] tracking-widest"
          >
            24H
          </text>
          <path
            v-if="windowArc"
            :d="windowArc"
            fill="none"
            stroke="var(--primary)"
            stroke-width="4"
            stroke-linecap="round"
            opacity="0.85"
          />
          <circle
            v-for="(m, i) in starts"
            :key="i"
            :cx="dialPoint(m, 50).x"
            :cy="dialPoint(m, 50).y"
            r="3.5"
            fill="var(--primary)"
            stroke="var(--card)"
            stroke-width="1.5"
          />
        </svg>
        <div v-if="window_" class="min-w-0 text-[12px]">
          <p class="text-muted-foreground">{{ t('summary.dash.clock.window') }}</p>
          <p class="mt-1 text-[18px] font-semibold tabular-nums">
            {{ clockLabel(window_.from) }} — {{ clockLabel(window_.to) }}
          </p>
        </div>
      </div>
    </Card>
  </div>
</template>

<style scoped>
.dash-grow-x {
  animation: dash-grow-x 0.7s cubic-bezier(0.2, 0.8, 0.2, 1) both;
  transform-origin: left;
}

@keyframes dash-grow-x {
  from {
    transform: scaleX(0);
  }
}
</style>

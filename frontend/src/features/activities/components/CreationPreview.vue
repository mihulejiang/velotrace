<script setup lang="ts">
import { GitCompare, Play } from '@lucide/vue'

/** Lightweight design samples. Only the selected, privacy-filtered ride may supply artwork. */
defineProps<{
  kind: string
  route?: string
  profile?: string
  headline: string
  ascent: string
  duration?: string
}>()
</script>

<template>
  <span
    v-if="kind === 'compare'"
    class="grid size-10 shrink-0 place-items-center rounded-input bg-primary/10 text-primary"
    aria-hidden="true"
  >
    <GitCompare class="size-5" />
  </span>
  <span
    v-else
    data-design
    aria-hidden="true"
    class="relative isolate flex h-20 w-full shrink-0 items-center justify-center overflow-hidden rounded-input tabular-nums sm:w-28"
    :class="{
      'bg-ink text-white': kind === 'magazine' || kind === 'sticker' || kind === 'set',
      'bg-surface text-brand-mid ring-1 ring-border/60 ring-inset': kind === 'route',
      'bg-brand-dark-surface text-brand-light': kind === 'climb' || kind === 'tour',
      'bg-ink text-brand-light': kind === 'film' || kind === 'summit',
      'sm:h-24 sm:w-40': kind === 'film' || kind === 'set',
    }"
  >
    <svg v-if="kind === 'sticker'" class="absolute inset-0 -z-10 size-full text-white/10">
      <defs>
        <pattern id="sticker-grid" width="16" height="16" patternUnits="userSpaceOnUse">
          <path d="M0 0h8v8H0zM8 8h8v8H8z" fill="currentColor" />
        </pattern>
      </defs>
      <rect width="100%" height="100%" fill="url(#sticker-grid)" />
    </svg>
    <svg
      v-if="kind === 'film' && profile"
      class="absolute inset-0 -z-10 size-full text-brand-dark-foreground/20"
      viewBox="0 0 120 56"
      preserveAspectRatio="none"
    >
      <path
        v-for="n in 8"
        :key="n"
        :d="profile"
        :transform="'translate(0 ' + (n * 7 - 26) + ')'"
        fill="none"
        stroke="currentColor"
        stroke-width="0.8"
      />
    </svg>
    <span
      v-if="kind === 'set'"
      class="absolute inset-y-3 start-1/2 w-11 translate-x-1 rotate-12 rounded-sm bg-brand-mid ring-1 ring-black/20"
    />
    <span
      class="relative flex h-full w-full flex-col items-center justify-center gap-0.5 py-1.5"
      :class="{
        'max-h-[84%] max-w-[72%] sm:max-w-[58%] w-20 -translate-x-2 -rotate-6 rounded-sm bg-ink px-0.5 ring-1 ring-white/30':
          kind === 'set',
        'max-w-20 border-x border-white/20 bg-brand-dark-surface/75': kind === 'film',
      }"
    >
      <svg
        v-if="profile && (kind === 'climb' || kind === 'summit')"
        viewBox="0 0 120 48"
        class="w-full max-w-36 px-1"
        :class="kind === 'climb' ? 'text-brand-dark-foreground' : 'text-effort'"
      >
        <path
          :d="profile"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linejoin="round"
        />
      </svg>
      <svg
        v-else-if="route"
        viewBox="0 0 280 148"
        class="w-full min-h-0 px-1 pt-1"
        :class="[
          kind === 'tour' || kind === 'film' ? 'h-16' : 'h-12',
          (kind === 'magazine' || kind === 'set' || kind === 'film') && 'text-effort',
        ]"
      >
        <path
          :d="route"
          stroke="currentColor"
          stroke-width="1.8"
          vector-effect="non-scaling-stroke"
          fill="none"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      </svg>
      <span v-if="kind === 'route'" class="h-px w-4/5 shrink-0 bg-current/50" />
      <span v-else-if="kind === 'magazine'" class="h-0.5 w-5 bg-effort" />
      <span
        v-if="kind !== 'film' && kind !== 'tour' && kind !== 'summit'"
        class="max-w-full shrink-0 truncate px-1 text-xs font-semibold tracking-tight"
        :class="{ 'text-micro': kind === 'set', 'text-sm': kind === 'magazine' }"
      >
        {{ kind === 'climb' ? ascent : headline }}
      </span>
    </span>
    <template v-if="kind === 'film' || kind === 'tour' || kind === 'summit'">
      <span
        class="absolute start-1.5 top-1.5 grid size-5 place-items-center rounded-full bg-black/70 text-white ring-1 ring-white/40"
      >
        <Play class="ms-0.5 size-2.5 fill-current" />
      </span>
      <span
        v-if="duration"
        class="absolute end-1.5 bottom-1 rounded-sm bg-black/70 px-1 text-micro text-white"
        dir="ltr"
        >0:{{ duration }}</span
      >
    </template>
  </span>
</template>

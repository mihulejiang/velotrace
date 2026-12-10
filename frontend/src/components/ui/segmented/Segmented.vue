<script setup lang="ts" generic="T extends string">
import { useId, type HTMLAttributes } from 'vue'
import { motion } from 'motion-v'

import { cn } from '@/lib/utils'
import type { SegmentedOption } from './types'

const props = withDefaults(
  defineProps<{
    options: ReadonlyArray<SegmentedOption<T>>
    /** Accessible name for the group. */
    label: string
    /** `xs` packs a toolbar row: smaller side padding and icon gap than `sm`. */
    size?: 'xs' | 'sm' | 'md'
    /** Stretch the segments to fill the available width. */
    block?: boolean
    class?: HTMLAttributes['class']
  }>(),
  { size: 'md', block: false, class: undefined },
)

const model = defineModel<T>({ required: true })

// The active pill is one shared-layout element: when the selection changes it
// springs from the old segment to the new one instead of jumping.
const pillId = `segmented-${useId()}`
const SPRING = { type: 'spring', bounce: 0.28, duration: 0.5 } as const
</script>

<template>
  <div
    role="group"
    :aria-label="label"
    :class="
      cn(
        'items-center gap-0.5 rounded-full p-0.5',
        block ? 'flex w-full' : 'inline-flex',
        props.class,
      )
    "
  >
    <button
      v-for="option in options"
      :key="option.value"
      type="button"
      :aria-pressed="model === option.value"
      :class="
        cn(
          'relative isolate inline-flex items-center justify-center rounded-full font-medium whitespace-nowrap transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
          size === 'xs'
            ? 'h-7 gap-1 px-1.5 text-xs'
            : size === 'sm'
              ? 'h-7 gap-1.5 px-2.5 text-xs'
              : 'h-8 gap-1.5 px-3.5 text-meta',
          block && 'flex-1',
          model === option.value
            ? 'text-primary-foreground'
            : 'text-muted-foreground hover:text-foreground',
        )
      "
      @click="model = option.value"
    >
      <motion.span
        v-if="model === option.value"
        :layout-id="pillId"
        :transition="SPRING"
        class="absolute inset-0 -z-10 rounded-full bg-primary shadow-[inset_0_1px_0_0_rgb(255_255_255/0.25),0_4px_14px_-4px_var(--primary)]"
        aria-hidden="true"
      />
      <component :is="option.icon" v-if="option.icon" class="size-3.5" aria-hidden="true" />
      {{ option.label }}
    </button>
  </div>
</template>

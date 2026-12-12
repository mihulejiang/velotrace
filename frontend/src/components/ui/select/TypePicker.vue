<script setup lang="ts" generic="T extends string, A extends string = ''">
import { computed } from 'vue'
import { Bike, Check, ChevronDown, ListFilter } from '@lucide/vue'
import { DropdownMenuRadioGroup, DropdownMenuRadioItem } from 'reka-ui'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'

const props = defineProps<{
  options: readonly T[]
  optionLabel: (value: T) => string
  label: string
  field?: boolean
  allLabel?: string
  allValue?: A
  compact?: boolean
}>()
const model = defineModel<T | A>({ required: true })

const all = computed(() => props.allValue ?? ('' as A))
const items = computed(() => [
  ...(props.allLabel ? [{ value: all.value, label: props.allLabel }] : []),
  ...props.options.map((value) => ({ value, label: props.optionLabel(value) })),
])
const current = computed(() =>
  props.allLabel && model.value === all.value
    ? props.allLabel
    : props.optionLabel(model.value as T),
)

function select(value: unknown) {
  const item = items.value.find((entry) => entry.value === value)
  if (item) model.value = item.value
}
</script>

<template>
  <DropdownMenu>
    <DropdownMenuTrigger
      :aria-label="label"
      :title="current"
      class="group inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap transition-colors outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50 data-[state=open]:text-primary"
      :class="[
        field
          ? 'h-10 min-w-0 w-full rounded-input border border-input px-2.5 text-sm data-[state=open]:border-primary/50'
          : compact
            ? 'h-full max-w-44 rounded-md px-3 text-meta max-lg:w-10 max-lg:px-0'
            : 'h-11 w-28 rounded-input border border-input px-2.5 text-sm data-[state=open]:border-primary/50 sm:w-40 sm:px-3',
        allLabel && model !== all ? 'bg-primary/10 text-primary' : !compact && 'bg-background',
      ]"
    >
      <Bike v-if="compact" class="size-4 shrink-0" aria-hidden="true" />
      <ListFilter v-else-if="!field" class="hidden size-4 shrink-0 sm:block" aria-hidden="true" />
      <span class="min-w-0 flex-1 truncate text-start" :class="compact && 'max-lg:hidden'">{{
        current
      }}</span>
      <ChevronDown
        class="size-3.5 shrink-0 opacity-70 transition-transform group-data-[state=open]:rotate-180"
        :class="compact && 'max-lg:hidden'"
        aria-hidden="true"
      />
    </DropdownMenuTrigger>
    <DropdownMenuContent
      :align="field && allLabel ? 'start' : 'end'"
      :class="field && allLabel ? 'w-(--reka-dropdown-menu-trigger-width)' : 'w-52'"
      :side-offset="6"
      :collision-padding="12"
      class="max-h-(--reka-dropdown-menu-content-available-height) max-w-(--reka-dropdown-menu-content-available-width) origin-(--reka-dropdown-menu-content-transform-origin) overflow-y-auto overscroll-contain rounded-card p-1.5 duration-150"
    >
      <DropdownMenuRadioGroup :model-value="model" @update:model-value="select">
        <template v-for="item in items" :key="item.value">
          <DropdownMenuRadioItem
            v-slot="{ checked }"
            :value="item.value"
            class="flex min-h-10 cursor-pointer wrap-anywhere items-center justify-between gap-2 rounded-input px-3 py-2 text-sm transition-colors outline-none select-none data-highlighted:bg-muted data-[state=checked]:bg-primary/10 data-[state=checked]:font-medium data-[state=checked]:text-primary lg:min-h-9"
          >
            {{ item.label }}
            <Check v-if="checked" class="size-4 shrink-0" aria-hidden="true" />
          </DropdownMenuRadioItem>
          <DropdownMenuSeparator v-if="item.value === all && options.length" class="mx-2" />
        </template>
      </DropdownMenuRadioGroup>
    </DropdownMenuContent>
  </DropdownMenu>
</template>

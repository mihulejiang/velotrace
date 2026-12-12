<script setup lang="ts">
import { computed, ref } from 'vue'
import { Check, ChevronDown, Languages } from '@lucide/vue'
import { DropdownMenuRadioGroup, DropdownMenuRadioItem } from 'reka-ui'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { useLocale } from '@/composables/useLocale'

defineProps<{ compact?: boolean }>()
const { t, locale, availableLocales, setLocale } = useLocale()
const pending = ref(false)
const current = computed(() => availableLocales.value.find((item) => item.code === locale.value))
const primary = computed(() =>
  availableLocales.value.filter(({ code }) => code === 'en' || code === 'zh-Hans'),
)
const others = computed(() =>
  availableLocales.value.filter((item) => !primary.value.includes(item)),
)

async function select(value: unknown): Promise<void> {
  const option = availableLocales.value.find((item) => item.code === value)
  if (!option || pending.value || option.code === locale.value) return
  pending.value = true
  try {
    await setLocale(option.code)
  } finally {
    pending.value = false
  }
}
</script>

<template>
  <DropdownMenu>
    <DropdownMenuTrigger as-child>
      <Button
        variant="outline"
        :size="compact ? 'icon-sm' : 'lg'"
        :aria-label="[t('app.language'), current?.label].filter(Boolean).join(' · ')"
        :title="t('app.language')"
        :disabled="pending"
        class="min-w-0 data-[state=open]:text-primary"
      >
        <Languages aria-hidden="true" />
        <template v-if="!compact">
          <span class="truncate">{{ current?.label ?? t('app.language') }}</span>
          <ChevronDown class="size-3.5 text-muted-foreground" aria-hidden="true" />
        </template>
      </Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent
      :align="compact ? 'end' : 'start'"
      :side-offset="6"
      :collision-padding="12"
      class="max-h-[min(22rem,var(--reka-dropdown-menu-content-available-height))] w-52 max-w-(--reka-dropdown-menu-content-available-width) overflow-y-auto overscroll-contain rounded-card p-1.5"
    >
      <DropdownMenuRadioGroup :model-value="locale" @update:model-value="select">
        <template v-for="(options, index) in [primary, others]" :key="index">
          <DropdownMenuSeparator v-if="index && options.length && primary.length" class="mx-2" />
          <DropdownMenuRadioItem
            v-for="option in options"
            :key="option.code"
            v-slot="{ checked }"
            :value="option.code"
            :lang="option.code"
            class="flex min-h-11 cursor-pointer items-center justify-between gap-2 rounded-input px-3 text-sm transition-colors outline-none select-none data-highlighted:bg-muted data-[state=checked]:bg-primary/10 data-[state=checked]:font-medium data-[state=checked]:text-primary lg:min-h-9"
          >
            {{ option.label }}
            <Check v-if="checked" class="size-4" aria-hidden="true" />
          </DropdownMenuRadioItem>
        </template>
      </DropdownMenuRadioGroup>
    </DropdownMenuContent>
  </DropdownMenu>
</template>

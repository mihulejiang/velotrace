<script setup lang="ts">
import { kListItem } from 'konsta/vue'

/**
 * Phone list row: Konsta's iOS row (press highlight, chevron, hairline) with
 * the app's text colours and type size. Props and slots pass straight through.
 */
defineOptions({ inheritAttrs: false })

const ROW_COLORS = {
  primaryTextIos: 'text-foreground',
  secondaryTextIos: 'text-muted-foreground',
  activeBgIos: 'active:bg-foreground/5',
}
</script>

<template>
  <kListItem v-bind="$attrs" :colors="ROW_COLORS" title-font-size-ios="text-[15px]">
    <template v-for="(_, name) in $slots" #[name]="slotProps">
      <slot :name="name" v-bind="slotProps ?? {}" />
    </template>
  </kListItem>
</template>

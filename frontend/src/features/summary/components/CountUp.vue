<script setup lang="ts">
import { computed, toRef } from 'vue'

import { useCountUp } from '@/features/summary/composables/useCountUp'
import { formatFixed } from '@/utils/formatNumber'

const props = withDefaults(
  defineProps<{
    /** The number to count up to. */
    value: number
    /** Decimal places shown. */
    digits?: number
  }>(),
  { digits: 0 },
)

const shown = useCountUp(toRef(props, 'value'))
const text = computed(() => formatFixed(shown.value, props.digits))
</script>

<template>
  <span class="tabular-nums">{{ text }}</span>
</template>

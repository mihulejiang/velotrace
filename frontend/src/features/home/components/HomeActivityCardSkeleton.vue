<script setup lang="ts">
import { Card } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
</script>

<template>
  <Card class="relative flex flex-col gap-3 overflow-hidden" aria-hidden="true">
    <Skeleton class="absolute inset-y-0 right-0 w-2/5 rounded-none opacity-60 max-sm:bottom-16" />
    <Skeleton class="h-3 w-32" />
    <Skeleton class="h-5 w-1/2" />
    <Skeleton class="h-8 w-28" />
    <div class="grid sm:max-w-3/5 grid-cols-3 gap-3 border-t border-(--surface-border) pt-2.5">
      <div v-for="n in 3" :key="n" class="space-y-1.5">
        <Skeleton class="h-2.5 w-10" />
        <Skeleton class="h-4 w-14" />
      </div>
    </div>
  </Card>
</template>
